import { rememberManualLaunch } from "../../queries/runners";
import { prepareSessionStartInstruction } from "./session-start-kickoff";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import { projectWorkflowLaunch } from "../agent-orchestrator/session-read-model/workflow-launch-projection";
import { useAgentOperationsContext, useAgentSessionsContext } from "../session-contexts";
import {
  createSessionStartWorkflowRunner,
  type RunSessionStartWorkflow,
  type SessionStartNotificationPublisher,
} from "./session-start-orchestration";
import { withWorktreeRefresh } from "./with-worktree-refresh";
import { startupPhaseEnded } from "../startup/startup-navigation";
import { observeStartupPreparation } from "../startup/startup-prepared-handoff";
import { errorMessage } from "../../lib/errors";
import type { WorkflowLaunchRequest, WorkspaceRecord } from "@openducktor/contracts";
import { useWorkspaceCheckout } from "../../workspaces/use-workspace-checkout";
import { requireWorkspaceCheckoutRef } from "../../workspaces/workspace-runner";
import { installWorkflowStartupRecovery } from "./workflow-startup-recovery";

/** Runs task launches and retains their progress in the originating connection. */
export function useSessionStartWorkflowRunner({
  workspace,
  notifications,
}: {
  /** The workspace of the launches. The runner of its checkout runs the sessions. */
  workspace: Pick<WorkspaceRecord, "workspaceId" | "workspaceName" | "checkouts"> | null;
  notifications?: SessionStartNotificationPublisher | undefined;
}): RunSessionStartWorkflow {
  const checkout = useWorkspaceCheckout(workspace);
  const store = useAgentSessionsContext();
  const queryClient = useQueryClient();
  const {
    host: { client: host },
    startupAttempts,
  } = useClientConnection();
  const { sendAgentMessage } = useAgentOperationsContext();
  const inlineAttempts = useRef(new Set<string>());
  useEffect(
    () => () => {
      for (const id of inlineAttempts.current)
        if (startupAttempts.getAttempt(id)?.presentation === "inline")
          startupAttempts.continueInBackground(id);
    },
    [startupAttempts, workspace?.workspaceId],
  );
  return useMemo(
    () => async (input) => {
      if (!workspace) throw new Error("Session start requires an explicit workspace.");
      const { workspaceId, runnerId } = requireWorkspaceCheckoutRef(
        workspace,
        input.task?.runnerId ?? input.decision.runnerId ?? checkout?.runnerId,
      );
      const origin = {
        workspaceId,
        runnerId,
        scope: { kind: "task" as const, taskId: input.request.taskId, role: input.request.role },
      };
      const existing = input.startupAttemptId
        ? startupAttempts.getAttempt(input.startupAttemptId)
        : null;
      if (
        input.startupAttemptId &&
        (!existing ||
          existing.origin.workspaceId !== workspaceId ||
          existing.origin.runnerId !== runnerId ||
          existing.origin.scope.kind !== "task" ||
          existing.origin.scope.taskId !== input.request.taskId ||
          existing.origin.scope.role !== input.request.role)
      )
        throw new Error("This session start belongs to another workspace or task.");
      const role = input.task?.taskWorkflow.roles.find(({ id }) => id === input.request.role);
      const id =
        existing?.id ??
        startupAttempts.begin({
          origin,
          label: `Start ${role?.label ?? "task"} session`,
          ...(role && { roleLabel: role.label }),
          presentation: "inline",
          instructionRequired: input.request.postStartAction !== "none",
        });
      if (!existing) inlineAttempts.current.add(id);
      let launchRequest: WorkflowLaunchRequest | null = null;
      const runner = createSessionStartWorkflowRunner({
        runnerId,
        workspaceId,
        sendAgentMessage,
        notifications,
        launchAttemptId: id,
        prepareRequest: ({ task, request, decision }) =>
          prepareSessionStartInstruction({
            runnerId,
            queryClient,
            workspaceId,
            task,
            request,
            targetBranch: decision.targetBranch,
          }),
        client: {
          agentSessionWorkflowLaunch: withWorktreeRefresh(queryClient, async (request) => {
            launchRequest = request;
            await observeStartupPreparation(queryClient, { runnerId, workspaceId }, id).catch(
              (cause) => {
                startupAttempts.rejectBeforeDispatch(id, errorMessage(cause));
                throw cause;
              },
            );
            const outcome = await startupAttempts.operation(id, (startup) =>
              host.agentSessionWorkflowLaunch({ ...request, startup }),
            );
            if (outcome.acceptedMessage) startupAttempts.setInstruction(id, { state: "accepted" });
            // A display failure must not undo the host outcome or permit a message resend.
            try {
              projectWorkflowLaunch(store, queryClient, outcome);
            } catch (cause) {
              console.error("Cannot project the launched workflow session.", cause);
            }
            if (outcome.status === "completed" && outcome.startupProgress?.prepared) {
              await startupAttempts.complete(id);
              rememberManualLaunch(queryClient, { workspaceId, runnerId });
            } else if (outcome.status === "completed") {
              startupAttempts.fail(
                id,
                "The session start is not confirmed. Check the session before you try again.",
                false,
              );
            }
            return outcome;
          }),
        },
      });
      try {
        const result = await runner(input);
        if (
          result.postStartActionError &&
          startupAttempts.getAttempt(id)?.status.phase !== "canceled"
        )
          startupAttempts.fail(id, result.postStartActionError.message);
        if (result.retryPostStartMessage) startupAttempts.setInstruction(id, { state: "not_sent" });
        if (launchRequest)
          installWorkflowStartupRecovery({
            queryClient,
            sessions: store,
            id,
            request: launchRequest,
            retryInstruction: result.retryPostStartMessage,
          });
        return result;
      } catch (cause) {
        const attempt = startupAttempts.getAttempt(id);
        if (!launchRequest) startupAttempts.rejectBeforeDispatch(id, errorMessage(cause));
        else if (
          attempt &&
          (!startupPhaseEnded(attempt) || (attempt.status.phase === "failed" && !attempt.error))
        )
          startupAttempts.fail(
            id,
            errorMessage(cause),
            attempt.status.phase === "failed" && attempt.status.confirmation === "current",
          );
        if (launchRequest)
          installWorkflowStartupRecovery({
            queryClient,
            sessions: store,
            id,
            request: launchRequest,
          });
        throw cause;
      }
    },
    [
      host,
      workspace,
      checkout,
      sendAgentMessage,
      notifications,
      store,
      queryClient,
      startupAttempts,
    ],
  );
}
