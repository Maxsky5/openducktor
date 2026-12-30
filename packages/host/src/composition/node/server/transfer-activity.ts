import { Effect } from "effect";
import { agentSessionRefKey } from "@openducktor/core";
import { hasSessionWork } from "../../../application/agent-sessions/session-foreground-readiness";
import { HostValidationError } from "../../../effect/host-errors";
import { withRunner } from "../../../ports/runner-registry-port";
import type {
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  TransferMove,
} from "@openducktor/contracts";
import type { Active } from "./transfer-admission";
import type { NodeServerServices } from "./node-server-handlers";

export function transferActivity(services: NodeServerServices, active: Active) {
  const { move, review, refs } = active;
  const items: TransferMove["active"] = [];
  const starts =
    move.kind === "task"
      ? services.taskSessions.workflowLaunchService
          .activeLaunches()
          .filter(
            ({ request }) =>
              request.workspaceId === move.workspaceId && request.taskId === move.taskId,
          )
      : services.workspaceChats.workspaceSessionLaunchService
          .activeLaunches()
          .filter(
            ({ request }) =>
              request.workspaceId === move.workspaceId &&
              request.sessionId &&
              review.family.ids.includes(request.sessionId),
          );
  active.cancelStarts.clear();
  for (const start of starts) {
    const itemId = start.request.startup?.startupAttemptId ?? start.id;
    items.push({
      itemId,
      canCancelStart: true,
      label: "Starting session · " + itemId,
      session: start.session,
    });
    active.cancelStarts.set(itemId, start.cancel);
  }
  const handoff = services.taskSessions.agentSessionCommandService.handoff;
  if (
    move.kind === "task"
      ? handoff?.hasUnresolvedTaskHandoff(move)
      : review.family.ids.some((sessionId) =>
          handoff?.hasUnresolvedHandoff({
            kind: "workspace_session",
            workspaceId: move.workspaceId,
            sessionId,
          }),
        )
  )
    items.push({ itemId: "handoff", label: "Waiting for the runtime handoff to settle." });
  for (const session of refs) {
    if (services.subagents.hasTransferWork(session))
      items.push({
        itemId: "delegated:" + session.externalSessionId,
        label: "Delegated work · " + session.externalSessionId,
        session,
      });
  }
  const wait = starts.length ? Effect.raceAll(starts.map((start) => start.settled)) : Effect.never;
  return { items, wait };
}

export function transferEvents(active: Pick<Active, "refs" | "move">) {
  const { move, refs } = active;
  const keys = new Set(refs.map(agentSessionRefKey));
  const includes = (ref: AgentSessionLiveRef) => keys.has(agentSessionRefKey(ref));
  const owns = (scope: { taskId: string } | { sessionId?: string | undefined }) =>
    "taskId" in scope
      ? move.kind === "task" && scope.taskId === move.taskId
      : !!scope.sessionId && move.childSessionIds?.includes(scope.sessionId) === true;
  const relevant = (event: AgentSessionLiveEnvelope) => {
    switch (event.type) {
      case "session_upsert":
        return includes(event.session.ref);
      case "session_operation_updated":
        return event.observation.kind === "handoff" && includes(event.observation.ref);
      case "session_removed":
      case "usage_limit_auto_resume_updated":
        return includes(event.ref);
      case "message_queue_updated":
        return includes(event.queue.target);
      case "fault":
        return !!event.statusUnavailable && !!event.ref && includes(event.ref);
      case "snapshot":
        return event.runnerId === move.sourceRunnerId && event.workspaceId === move.workspaceId;
      case "task_session_records_updated":
        return (
          event.runnerId === move.sourceRunnerId &&
          event.workspaceId === move.workspaceId &&
          owns(event)
        );
      case "subagent_run_changed":
        return (
          event.runnerId === move.sourceRunnerId &&
          event.workspaceId === move.workspaceId &&
          owns(event.parent)
        );
      case "transcript_event":
        return (
          (event.event.type === "session_finished" ||
            event.event.type === "session_idle" ||
            event.event.type === "session_turn_finished") &&
          includes(event.event.sessionRef)
        );
      default:
        return false;
    }
  };
  return { includes, owns, relevant };
}

export const liveTransferActivity = (services: NodeServerServices, active: Active) =>
  withRunner(
    active.review.ready.source,
    Effect.gen(function* () {
      const { live } = services.ports.runner;
      const items: TransferMove["active"] = [];
      for (const session of active.refs) {
        const result = yield* live.read(session);
        const snapshot = result.type === "live" ? result.session : null;
        if (snapshot?.statusUnavailableReason)
          return yield* new HostValidationError({
            message: session.externalSessionId + ": " + snapshot.statusUnavailableReason,
          });
        const working = snapshot && hasSessionWork(snapshot);
        if (!working && !(yield* live.hasScheduledAutoResume(session))) continue;
        items.push({
          session,
          itemId: JSON.stringify([session.runtimeProfileId, session.externalSessionId]),
          label:
            (snapshot?.title || session.externalSessionId) +
            " · " +
            (working ? snapshot.activity : "scheduled resume"),
        });
      }
      return items;
    }),
  );
