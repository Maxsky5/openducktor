import {
  type WorkspaceSession,
  RUNNER_COMMAND_INPUT_SCHEMAS,
  workspaceSessionArchiveInputSchema,
  workspaceSessionForkInputSchema,
  workspaceSessionListInputSchema,
  workspaceSessionRefInputSchema,
  workspaceSessionStartInputSchema,
  workspaceSessionRenameInputSchema,
  workspaceSessionSetDraftMcpServersInputSchema,
  workspaceSessionSetDraftModelInputSchema,
  workspaceSessionSetPullRequestMergeActionInputSchema,
  workspaceSessionSetTargetBranchInputSchema,
} from "@openducktor/contracts";
import { Effect, Exit } from "effect";
import type { z } from "zod";
import type { WorkspaceSessionService } from "../../application/workspaces/workspace-session-service";
import type { WorkspaceSessionUpdatedPublisher } from "../../application/workspaces/workspace-session-persistence-callbacks";
import { causeMessage, HostValidationError } from "../../effect/host-errors";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import type { HostCommandArgs } from "./command-inputs";
import { startupStep } from "../../application/agent-sessions/session-startup-progress";

export const createWorkspaceSessionCommandHandlers = (
  service: WorkspaceSessionService,
  publishUpdated: WorkspaceSessionUpdatedPublisher,
) => {
  /** A command that changes one session and publishes the changed session. */
  const publishing =
    <Input extends { workspaceId: string }, Session extends WorkspaceSession, E>(
      schema: z.ZodType<Input>,
      change: (input: Input) => Effect.Effect<Session, E>,
    ) =>
    (args: HostCommandArgs) =>
      parseInput(schema, args).pipe(
        Effect.flatMap((input) =>
          change(input).pipe(Effect.tap((session) => publishUpdated(input.workspaceId, session))),
        ),
      );
  return {
    workspace_session_ids_list: (args) =>
      parseInput(workspaceSessionListInputSchema, args).pipe(
        Effect.flatMap(({ workspaceId }) => service.listIds(workspaceId)),
      ),
    workspace_session_list_active: (args) =>
      parseInput(workspaceSessionListInputSchema, args).pipe(
        Effect.flatMap(({ workspaceId }) => service.listActive(workspaceId)),
      ),
    workspace_session_list_archived: (args) =>
      parseInput(workspaceSessionListInputSchema, args).pipe(
        Effect.flatMap(({ workspaceId }) => service.listArchived(workspaceId)),
      ),
    workspace_session_get: (args) =>
      parseInput(workspaceSessionRefInputSchema, args).pipe(Effect.flatMap(service.get)),
    workspace_session_archive_preview: (args) =>
      parseInput(workspaceSessionRefInputSchema, args).pipe(Effect.flatMap(service.archivePreview)),
    workspace_session_worktrees_list: (args) =>
      parseInput(RUNNER_COMMAND_INPUT_SCHEMAS.workspace_session_worktrees_list, args).pipe(
        Effect.flatMap(({ workspaceId }) => service.listWorktrees(workspaceId)),
      ),
    workspace_session_fork: (args) =>
      parseInput(workspaceSessionForkInputSchema, args).pipe(
        Effect.flatMap((input) =>
          Effect.gen(function* () {
            const result = yield* service.fork(input);
            const published = yield* Effect.exit(
              startupStep(
                { id: "publish", label: "Update session list" },
                Effect.suspend(() => publishUpdated(input.workspaceId, result.record)),
              ),
            );
            if (Exit.isFailure(published))
              result.syncWarning = `The fork was saved, but session updates could not sync: ${causeMessage(published.cause)}. Reconnect to refresh sessions.`;
            return result;
          }),
        ),
      ),
    workspace_session_start: (args) =>
      parseInput(workspaceSessionStartInputSchema, args).pipe(
        Effect.flatMap((input) =>
          service
            .start(input)
            .pipe(
              Effect.tap(({ session }) =>
                startupStep(
                  { id: "publish", label: "Update session list" },
                  publishUpdated(input.workspaceId, session),
                ),
              ),
            ),
        ),
      ),
    workspace_session_set_draft_model: publishing(
      workspaceSessionSetDraftModelInputSchema,
      service.setDraftModel,
    ),
    workspace_session_set_draft_mcp_servers: publishing(
      workspaceSessionSetDraftMcpServersInputSchema,
      service.setDraftMcpServers,
    ),
    workspace_session_set_target_branch: publishing(
      workspaceSessionSetTargetBranchInputSchema,
      service.setTargetBranch,
    ),
    workspace_session_set_pull_request_merge_action: publishing(
      workspaceSessionSetPullRequestMergeActionInputSchema,
      service.setPullRequestMergeAction,
    ),
    workspace_session_rename: publishing(workspaceSessionRenameInputSchema, service.rename),
    workspace_session_archive: publishing(workspaceSessionArchiveInputSchema, service.archive),
    workspace_session_restore: publishing(workspaceSessionRefInputSchema, service.restore),
  } satisfies HostCommandHandlerDefinitions;
};

const parseInput = <A>(schema: z.ZodType<A>, args: HostCommandArgs) =>
  Effect.try({
    try: () => schema.parse(args),
    catch: (cause) =>
      new HostValidationError({
        message:
          cause instanceof Error ? cause.message : "Invalid Workspace Session command input.",
        field: "args",
        cause,
      }),
  });
