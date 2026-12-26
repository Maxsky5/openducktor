import type {
  TerminalContext,
  TerminalCreateRequest,
  TerminalOwnedLaunchSpec,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostResourceError } from "../../effect/host-errors";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { GitPort } from "../../ports/git-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { TaskWorktreeService } from "../tasks/worktrees/task-worktree-service";
import { findSavedWorkspaceSession } from "../workspaces/workspace-session-record-reader";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-model";
import { requireCheckout } from "../../domain/workspace-checkout";
import { classifyWorkspaceCheckout } from "../git/workspace-checkout";
import { validateWorkspaceSessionTarget } from "../git/workspace-session-target-check";
import { isTaskTerminalContext, isWorkspaceSessionTerminalContext } from "./terminal-context";
import { TerminalServiceError } from "./terminal-service-error";

type TerminalTarget = { runnerId: string; context: TerminalContext; workingDir: string };

export type TerminalTargetServices = {
  filesystem: FilesystemPort;
  git: GitPort;
  taskWorktrees: Pick<TaskWorktreeService, "getTaskWorktree">;
  workspaceSessions: {
    settings: Pick<WorkspaceSettingsService, "getLocalRepoConfig">;
    store: Pick<WorkspaceSessionStorePort, "get">;
  };
};

const ARCHIVED_SESSION = "This session is archived. Restore it before opening a terminal.";

const sessionUnavailable = (message: string, cause?: unknown): TerminalServiceError =>
  new TerminalServiceError({
    code: "workspace_session_unavailable",
    operation: "create",
    message,
    cause,
  });

export const createTerminalTargetResolver = ({
  filesystem,
  git,
  taskWorktrees,
  workspaceSessions,
}: TerminalTargetServices) => {
  /** The checkout folder of the workspace on this runner. */
  const readRepoPath = (
    workspaceId: string,
    code: "task_worktree_unavailable" | "workspace_session_unavailable",
  ): Effect.Effect<string, TerminalServiceError> =>
    workspaceSessions.settings.getLocalRepoConfig(workspaceId).pipe(
      Effect.flatMap(requireCheckout),
      Effect.map((checkout) => checkout.repoPath),
      Effect.mapError(
        (cause) =>
          new TerminalServiceError({
            code,
            operation: "create",
            message: `Cannot read Workspace ${workspaceId}: ${cause.message}`,
            cause,
          }),
      ),
    );

  const resolveTask = (
    runnerId: string,
    context: Extract<TerminalContext, { taskId: string }>,
    workingDir: string,
  ): Effect.Effect<TerminalOwnedLaunchSpec, TerminalServiceError> =>
    Effect.gen(function* () {
      const savedRepoPath = yield* readRepoPath(context.workspaceId, "task_worktree_unavailable");
      const repoPath = yield* filesystem.canonicalize(savedRepoPath).pipe(
        Effect.mapError(
          (cause) =>
            new TerminalServiceError({
              code: "working_directory_inaccessible",
              operation: "create",
              message: `Cannot resolve terminal repository path: ${savedRepoPath}`,
              workingDir: savedRepoPath,
              cause,
            }),
        ),
      );
      const worktree = yield* taskWorktrees
        .getTaskWorktree({
          workspaceId: context.workspaceId,
          taskId: context.taskId,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new TerminalServiceError({
                code: "task_worktree_unavailable",
                operation: "create",
                message: `Cannot find task ${context.taskId}'s worktree: ${cause.message}`,
                cause,
              }),
          ),
        );
      if (!worktree) {
        return yield* new TerminalServiceError({
          code: "task_worktree_unavailable",
          operation: "create",
          message: `Task ${context.taskId} has no worktree. Create or restore its worktree before opening a terminal.`,
        });
      }
      const savedWorkingDir = yield* filesystem.canonicalize(worktree.workingDirectory).pipe(
        Effect.mapError(
          (cause) =>
            new TerminalServiceError({
              code: "task_worktree_unavailable",
              operation: "create",
              message: `Cannot use task ${context.taskId}'s worktree: ${cause.message}`,
              cause,
            }),
        ),
      );
      const registered = yield* classifyWorkspaceCheckout(git, {
        canonicalRepoPath: repoPath,
        canonicalDirectory: savedWorkingDir,
      }).pipe(
        // Git lists the repository checkout as a worktree too.
        Effect.map((checkout) => checkout === "local_worktree" || checkout === "local_repo_root"),
        Effect.mapError(
          (cause) =>
            new TerminalServiceError({
              code: "task_worktree_unavailable",
              operation: "create",
              message: `Cannot check task ${context.taskId}'s worktree: ${cause.message}`,
              cause,
            }),
        ),
      );
      if (!registered) {
        return yield* new TerminalServiceError({
          code: "task_worktree_unavailable",
          operation: "create",
          message: `Task ${context.taskId}'s directory is not a registered worktree of this repository. Restore the worktree before opening a terminal.`,
        });
      }
      const requestedWorkingDir = yield* filesystem.canonicalize(workingDir).pipe(
        Effect.mapError(
          (cause) =>
            new TerminalServiceError({
              code: "invalid_working_directory",
              operation: "create",
              message: `Cannot resolve requested terminal directory: ${cause.message}`,
              workingDir,
              cause,
            }),
        ),
      );
      if (requestedWorkingDir !== savedWorkingDir) {
        return yield* new TerminalServiceError({
          code: "invalid_working_directory",
          operation: "create",
          message: `Terminal directory does not match task ${context.taskId}'s worktree: ${worktree.workingDirectory}. Reopen the task and retry.`,
          workingDir,
        });
      }
      return { runnerId, context, workingDir: savedWorkingDir };
    });

  /** The canonical checkout folder of the workspace of a session or its draft. */
  const canonicalSessionRepoPath = (
    workspaceId: string,
  ): Effect.Effect<string, TerminalServiceError> =>
    readRepoPath(workspaceId, "workspace_session_unavailable").pipe(
      Effect.flatMap((repoPath) =>
        git
          .canonicalizePath(repoPath)
          .pipe(
            Effect.mapError((cause) =>
              sessionUnavailable(`Cannot resolve Workspace repository: ${cause.message}`, cause),
            ),
          ),
      ),
    );

  const canonicalRequestedDirectory = (
    workingDir: string,
  ): Effect.Effect<string, TerminalServiceError> =>
    git.canonicalizePath(workingDir).pipe(
      Effect.mapError(
        (cause) =>
          new TerminalServiceError({
            code: "invalid_working_directory",
            operation: "create",
            message: `Cannot resolve requested terminal directory: ${cause.message}`,
            workingDir,
            cause,
          }),
      ),
    );

  const resolveWorkspaceSession = (
    runnerId: string,
    context: Extract<TerminalContext, { kind: "workspace_session" }>,
    workingDir: string,
  ): Effect.Effect<TerminalOwnedLaunchSpec, TerminalServiceError> =>
    Effect.gen(function* () {
      const repoPath = yield* canonicalSessionRepoPath(context.workspaceId);
      const session = yield* workspaceSessions.store
        .get({ workspaceId: context.workspaceId, sessionId: context.sessionId })
        .pipe(
          Effect.mapError(
            (cause) =>
              new TerminalServiceError({
                code: "workspace_session_unavailable",
                operation: "create",
                message:
                  cause instanceof HostResourceError
                    ? `Workspace Session ${context.sessionId} no longer exists. Select an active session.`
                    : `Cannot read Workspace Session ${context.sessionId}: ${cause.message}`,
                cause,
              }),
          ),
        );
      if (session.archivedAt !== null) {
        return yield* sessionUnavailable(ARCHIVED_SESSION);
      }
      const target = session.executionTarget;
      if (target.kind === "local_worktree" && target.worktreeState === "removed") {
        return yield* new TerminalServiceError({
          code: "workspace_session_unavailable",
          operation: "create",
          message:
            "This session's worktree was removed. Restore the worktree before opening a terminal.",
        });
      }
      yield* validateWorkspaceSessionTarget({ git }, repoPath, target).pipe(
        Effect.mapError(
          (cause) =>
            new TerminalServiceError({
              code: "workspace_session_unavailable",
              operation: "create",
              message: `Cannot use this session's saved directory: ${cause.message}`,
              cause,
            }),
        ),
      );
      const requestedWorkingDir = yield* canonicalRequestedDirectory(workingDir);
      const savedWorkingDir = yield* git.canonicalizePath(target.workingDirectory).pipe(
        Effect.mapError(
          (cause) =>
            new TerminalServiceError({
              code: "workspace_session_unavailable",
              operation: "create",
              message: `Cannot resolve this session's saved directory: ${cause.message}`,
              cause,
            }),
        ),
      );
      if (requestedWorkingDir !== savedWorkingDir) {
        return yield* new TerminalServiceError({
          code: "invalid_working_directory",
          operation: "create",
          message: `Terminal directory does not match this session's saved directory: ${target.workingDirectory}. Reopen the session and retry.`,
          workingDir,
        });
      }
      return { runnerId, context, workingDir: savedWorkingDir };
    });

  /**
   * The folder of a terminal of a new session draft. The draft has no saved target, so the client
   * chooses the repository checkout or a registered worktree. The rule also holds just after the
   * launch saved the session, when a create request of the draft can still arrive.
   */
  const resolveSessionDraft = (
    runnerId: string,
    context: Extract<TerminalContext, { kind: "workspace_session" }>,
    workingDir: string,
  ): Effect.Effect<TerminalOwnedLaunchSpec, TerminalServiceError> =>
    Effect.gen(function* () {
      const canonicalRepoPath = yield* canonicalSessionRepoPath(context.workspaceId);
      const session = yield* findSavedWorkspaceSession(workspaceSessions.store, context).pipe(
        Effect.mapError((cause) =>
          sessionUnavailable(
            `Cannot read Workspace Session ${context.sessionId}: ${cause.message}`,
            cause,
          ),
        ),
      );
      if (session !== null && session.archivedAt !== null)
        return yield* sessionUnavailable(ARCHIVED_SESSION);
      const canonicalDirectory = yield* canonicalRequestedDirectory(workingDir);
      const checkout = yield* classifyWorkspaceCheckout(git, {
        canonicalRepoPath,
        canonicalDirectory,
      }).pipe(
        Effect.mapError((cause) =>
          sessionUnavailable(`Cannot check the terminal directory: ${cause.message}`, cause),
        ),
      );
      if (checkout !== "local_repo_root" && checkout !== "local_worktree")
        return yield* new TerminalServiceError({
          code: "invalid_working_directory",
          operation: "create",
          message: `Terminal directory is not the checkout or a registered worktree of this workspace: ${workingDir}. Select another work location and retry.`,
          workingDir,
        });
      return { runnerId, context, workingDir: canonicalDirectory };
    });

  /** Resolves the saved target of a task or chat owner. */
  const resolveOwned = ({
    runnerId,
    context,
    workingDir,
  }: TerminalOwnedLaunchSpec): Effect.Effect<TerminalOwnedLaunchSpec, TerminalServiceError> =>
    isTaskTerminalContext(context)
      ? resolveTask(runnerId, context, workingDir)
      : resolveWorkspaceSession(runnerId, context, workingDir);

  return {
    resolve({
      runnerId,
      context,
      workingDir,
      draft,
    }: TerminalCreateRequest): Effect.Effect<TerminalTarget, TerminalServiceError> {
      if (draft && isWorkspaceSessionTerminalContext(context))
        return resolveSessionDraft(runnerId, context, workingDir);
      return isTaskTerminalContext(context) || isWorkspaceSessionTerminalContext(context)
        ? resolveOwned({ runnerId, context, workingDir })
        : Effect.succeed({ runnerId, context, workingDir });
    },
    resolveOwned,
  };
};
