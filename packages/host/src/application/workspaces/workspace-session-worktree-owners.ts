import { CurrentRunner } from "../../ports/runner-registry-port";
import {
  checkoutForRunner,
  type RepoConfig,
  type WorkspaceSession,
  type WorkspaceSessionArchivePreview,
  type TaskWorktreeOwners,
  type WorktreeOwners,
} from "@openducktor/contracts";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { describeWorktreeOwners, emptyWorktreeOwners } from "@openducktor/core";
import { Effect } from "effect";
import { normalizePathForComparison } from "../../domain/path-comparison";
import { displayTitle } from "../../domain/workspace-sessions/workspace-session-title";
import {
  type HostError,
  HostInvariantError,
  HostOperationError,
  HostValidationError,
} from "../../effect/host-errors";
import type { ClaudeSessionMetadataPort } from "../../ports/claude-session-metadata-port";
import type { TaskOwnershipReader, TaskStoreError } from "../../ports/task-repository-ports";
import type {
  WorkspaceSessionStorePort,
  WorkspaceSessionStoreScope,
  WorktreeOwnershipChat,
} from "../../ports/workspace-session-store-port";
import type { HistoryOwnerRead } from "../../ports/task-worktree-owner-port";
import type { TaskWorktreeRef, WorktreeOwnerPaths } from "@openducktor/contracts/runner-link";
import type { WorktreeOwnerPathsPort } from "../../ports/task-cleanup-port";
import type { CheckoutSettingsReads } from "../../ports/settings-config-port";

export type WorktreeOwnerDependencies = {
  /** The settings with the checkout of each workspace, which can be the source of a worktree. */
  checkoutSettings: Pick<CheckoutSettingsReads, "readConfig">;
  /** Resolves the paths of one owner read on the machine of the worktrees, in one call. */
  ownerPaths: WorktreeOwnerPathsPort;
  store: Pick<WorkspaceSessionStorePort, "listForWorktreeOwnership">;
  claudeSessionMetadata: ClaudeSessionMetadataPort;
  taskOwnership: Pick<TaskOwnershipReader, "listOpenTasksForWorktreeOwnership">;
};

/** The chat or the tasks that remove the worktrees. They are never their own owners. */
type OwnerReadSource =
  | { kind: "chat"; sessionId: string }
  | { kind: "tasks"; taskIds: readonly string[] };

function outsideChatFamily(
  sessions: WorktreeOwnershipChat[],
  workspaceId: string,
  sourceId: string,
) {
  const children = new Map<string, string[]>();
  for (const chat of sessions) {
    if (chat.workspaceId !== workspaceId || !chat.sideChatParentKey) continue;
    const ids = children.get(chat.sideChatParentKey) ?? [];
    ids.push(chat.id);
    children.set(chat.sideChatParentKey, ids);
  }
  const family = new Set([sourceId]);
  for (const sessionId of family) {
    const key = handoffChatKey({ kind: "workspace_session", workspaceId, sessionId });
    for (const id of children.get(key) ?? []) family.add(id);
  }
  return sessions.filter((chat) => chat.workspaceId !== workspaceId || !family.has(chat.id));
}

/**
 * Archive removal stops when another workspace, a task, or another saved chat still needs the
 * worktree. A Claude chat whose native history uses it also stops it, because archive asks for no
 * confirmation of these chats.
 */
export const requireNoWorktreeOwners = (
  dependencies: WorktreeOwnerDependencies,
  scope: WorkspaceSessionStoreScope,
  source: WorkspaceSession,
): Effect.Effect<void, HostError | TaskStoreError> =>
  Effect.gen(function* () {
    const lines = yield* readWorktreeOwnerLines(dependencies, scope, source);
    if (lines.length === 0) return;
    return yield* new HostValidationError({
      field: "removeWorktree",
      message: `Cannot remove this worktree. ${lines.map((line) => line.text).join(" ")} Turn off worktree removal to archive this session.`,
    });
  });

/** True when an owner that `requireNoWorktreeOwners` checks needs the worktree of the chat. */
export const hasWorktreeOwners = (
  dependencies: WorktreeOwnerDependencies,
  scope: WorkspaceSessionStoreScope,
  source: WorkspaceSession,
): Effect.Effect<boolean, HostError | TaskStoreError> =>
  readWorktreeOwnerLines(dependencies, scope, source).pipe(Effect.map((lines) => lines.length > 0));

const readWorktreeOwnerLines = (
  dependencies: WorktreeOwnerDependencies,
  scope: WorkspaceSessionStoreScope,
  source: WorkspaceSession,
) =>
  readWorktreePathOwners(dependencies, scope, [source.executionTarget.workingDirectory], {
    source: { kind: "chat", sessionId: source.id },
    history: "required",
  }).pipe(Effect.map(({ owners }) => describeWorktreeOwners(owners)));

/**
 * Reads the chats and open tasks that need the worktree of the source chat, in every configured
 * workspace. A closed workspace still counts, because its records can return when it reopens.
 */
export const readWorktreeOwners = (
  dependencies: WorktreeOwnerDependencies,
  scope: WorkspaceSessionStoreScope,
  source: WorkspaceSession,
): Effect.Effect<
  Pick<WorkspaceSessionArchivePreview, "sharedWith" | "taskOwners">,
  HostError | TaskStoreError
> =>
  Effect.gen(function* () {
    const { owners } = yield* readWorktreePathOwners(
      dependencies,
      scope,
      [source.executionTarget.workingDirectory],
      { source: { kind: "chat", sessionId: source.id }, history: "required" },
    );
    const [checkoutWorkspace] = owners.checkoutWorkspaces;
    if (checkoutWorkspace !== undefined) {
      return yield* new HostValidationError({
        field: "removeWorktree",
        message: `Cannot remove this worktree because workspace ${checkoutWorkspace} uses it as its repository checkout. Turn off worktree removal to archive this session.`,
      });
    }
    return { sharedWith: [...owners.chats, ...owners.historyChats], taskOwners: owners.tasks };
  });

/**
 * Reads the owners of the source worktrees in every configured workspace: other workspaces that use
 * one as their repository checkout, open tasks, saved chats that work in one, and saved Claude chats
 * whose native history uses one. Paths match after alias resolution, so a symlink path and its real
 * path are the same worktree. The server reads the owner records, then one runner call resolves
 * every path. `missingSources: "drop"` leaves out the source worktrees that do not exist.
 */
export const readWorktreePathOwners = (
  dependencies: WorktreeOwnerDependencies,
  scope: WorkspaceSessionStoreScope,
  worktreePaths: readonly string[],
  options: { source: OwnerReadSource; history: HistoryOwnerRead; missingSources?: "drop" | "keep" },
): Effect.Effect<TaskWorktreeOwners, HostError | TaskStoreError> =>
  Effect.gen(function* () {
    const { source } = options;
    const runnerId = (yield* CurrentRunner)?.authority.runnerId;
    const config = yield* dependencies.checkoutSettings.readConfig();
    const byId = new Map<string, OwnerWorkspace>([[scope.workspaceId, { scope, config: null }]]);
    for (const [workspaceId, workspace] of Object.entries(config.workspaces)) {
      byId.set(workspaceId, {
        scope: byId.get(workspaceId)?.scope ?? { workspaceId },
        config: workspace,
      });
    }
    const workspaces = [...byId.values()];
    // A task worktree path needs the workspace settings. Without them, no task can own it.
    const configured = workspaces.flatMap(({ scope: candidate, config: candidateConfig }) =>
      candidateConfig && (!runnerId || checkoutForRunner(candidateConfig, runnerId))
        ? [{ scope: candidate, config: candidateConfig }]
        : [],
    );
    const [sessions, tasks] = yield* Effect.all(
      [
        dependencies.store.listForWorktreeOwnership({
          runnerId,
          workspaces: workspaces.map((workspace) => workspace.scope),
        }),
        configured.length === 0
          ? Effect.succeed([])
          : dependencies.taskOwnership.listOpenTasksForWorktreeOwnership({
              runnerId,
              workspaces: configured.map((workspace) => workspace.scope),
            }),
      ],
      { concurrency: 2 },
    );
    const checkouts = configured.flatMap(({ scope: candidate, config: candidateConfig }) => {
      const checkout = checkoutForRunner(candidateConfig, runnerId);
      return candidate.workspaceId !== scope.workspaceId && checkout
        ? [{ name: candidateConfig.workspaceName, repoPath: checkout.repoPath }]
        : [];
    });
    const chatSessions =
      source.kind === "chat"
        ? outsideChatFamily(sessions, scope.workspaceId, source.sessionId)
        : sessions;
    const configs = new Map(
      configured.map(({ scope: candidate, config: candidateConfig }) => [
        candidate.workspaceId,
        candidateConfig,
      ]),
    );
    const taskCandidates = tasks.filter(
      (task) =>
        configs.has(task.workspaceId) &&
        !(
          source.kind === "tasks" &&
          task.workspaceId === scope.workspaceId &&
          source.taskIds.includes(task.taskId)
        ),
    );
    // The runner resolves the task worktree of each task in the same call.
    const resolved = yield* resolveOwnerReadPaths(dependencies.ownerPaths, {
      sourcePaths: worktreePaths,
      ownerPaths: [
        ...checkouts.map((checkout) => checkout.repoPath),
        ...chatSessions.map((session) => session.workingDirectory),
        ...taskCandidates.flatMap((task) => task.sessionDirectories),
      ],
      taskWorktrees: taskCandidates.map(({ workspaceId, taskId }) => ({ workspaceId, taskId })),
      missingSources: options.missingSources ?? "keep",
    });
    if (resolved.sourcePaths.size === 0)
      return { owners: emptyWorktreeOwners(), historyReadErrors: [] };
    const sourcePaths = resolved.sourcePaths;
    const isSource = (path: string) => resolved.isSource(path);
    const checkoutWorkspaces = checkouts
      .filter((checkout) => isSource(checkout.repoPath))
      .map((checkout) => checkout.name);
    const names = new Map(
      workspaces.map(({ scope: candidate, config: candidateConfig }) => [
        candidate.workspaceId,
        candidateConfig?.workspaceName ?? candidate.workspaceId,
      ]),
    );
    const chatCandidates = chatSessions.map((session) => ({
      workspaceName: names.get(session.workspaceId) ?? session.workspaceId,
      session,
      executionPath: resolved.pathOf(session.workingDirectory),
    }));
    const { chats, historyChats, historyReadErrors } = yield* readChatOwners(dependencies, {
      history: options.history,
      sourcePaths,
      candidates: chatCandidates,
    });
    const taskKey = (task: TaskWorktreeRef) => `${task.workspaceId}\0${task.taskId}`;
    const sourceTaskWorktrees = new Set(
      resolved.taskWorktrees.filter((task) => isSource(task.worktreePath)).map(taskKey),
    );
    const taskOwners = taskCandidates
      .filter(
        (task) => sourceTaskWorktrees.has(taskKey(task)) || task.sessionDirectories.some(isSource),
      )
      .map((task) => ({
        workspaceId: task.workspaceId,
        taskId: task.taskId,
        title: task.title,
      }));
    return {
      owners: { checkoutWorkspaces, tasks: taskOwners, chats, historyChats },
      historyReadErrors,
    };
  });

/** The resolved paths of one owner read. */
type ResolvedOwnerReadPaths = {
  sourcePaths: ReadonlySet<string>;
  /** The task worktree of each task of the read, as the runner resolved it. */
  taskWorktrees: WorktreeOwnerPaths["taskWorktrees"];
  /** The resolved path of an owner path, or null for a path that the read did not resolve. */
  pathOf: (path: string) => string | null;
  isSource: (path: string) => boolean;
};

const resolveOwnerReadPaths = (
  ownerPaths: WorktreeOwnerPathsPort,
  input: {
    sourcePaths: readonly string[];
    ownerPaths: readonly string[];
    taskWorktrees: readonly TaskWorktreeRef[];
    missingSources: "drop" | "keep";
  },
): Effect.Effect<ResolvedOwnerReadPaths, HostError | TaskStoreError> =>
  Effect.gen(function* () {
    // Sessions of one task or one worktree share directories, so the read resolves each once.
    const requested = [...new Set(input.ownerPaths)];
    const result = yield* ownerPaths.resolveOwnerPaths({
      sourcePaths: [...input.sourcePaths],
      ownerPaths: requested,
      taskWorktrees: [...input.taskWorktrees],
      missingSources: input.missingSources,
    });
    const resolved = new Map(
      result.ownerPaths.map(([path, resolvedPath]) => [
        path,
        normalizePathForComparison(resolvedPath),
      ]),
    );
    if (
      [...requested, ...result.taskWorktrees.map(({ worktreePath }) => worktreePath)].some(
        (path) => !resolved.has(path),
      )
    ) {
      return yield* new HostInvariantError({
        invariant: "worktree_owners.resolved_paths",
        message: "The runner did not resolve every worktree owner path.",
      });
    }
    const sourcePaths = new Set(result.sourcePaths.map(normalizePathForComparison));
    const pathOf = (path: string) => resolved.get(path) ?? null;
    return {
      sourcePaths,
      taskWorktrees: result.taskWorktrees,
      pathOf,
      isSource: (path) => {
        const resolvedPath = pathOf(path);
        return resolvedPath !== null && sourcePaths.has(resolvedPath);
      },
    };
  });

type ChatCandidate = {
  workspaceName: string;
  session: WorktreeOwnershipChat;
  executionPath: string | null;
};

const chatOwner = ({ session }: ChatCandidate) => ({
  workspaceId: session.workspaceId,
  sessionId: session.id,
  title: displayTitle(session),
});

/**
 * Reads the saved chats that need a source worktree: a chat that is not archived and works there,
 * or a Claude chat whose native history uses it. One batch reads the native metadata of every
 * other Claude chat, and one runner call resolves their history folders.
 */
const readChatOwners = (
  dependencies: WorktreeOwnerDependencies,
  {
    history,
    sourcePaths,
    candidates,
  }: {
    history: HistoryOwnerRead;
    sourcePaths: ReadonlySet<string>;
    candidates: readonly ChatCandidate[];
  },
): Effect.Effect<
  Pick<WorktreeOwners, "chats" | "historyChats"> & { historyReadErrors: string[] },
  HostError | TaskStoreError
> =>
  Effect.gen(function* () {
    const worksThere = (candidate: ChatCandidate) =>
      candidate.session.archivedAt === null &&
      candidate.executionPath !== null &&
      sourcePaths.has(candidate.executionPath);
    const chats = candidates.filter(worksThere).map(chatOwner);
    const claudeChats =
      history === "none"
        ? []
        : candidates.flatMap((candidate) => {
            const { runtimeKind, externalSessionId } = candidate.session;
            if (worksThere(candidate) || runtimeKind !== "claude" || externalSessionId === null)
              return [];
            return [{ ...candidate, externalSessionId }];
          });
    if (claudeChats.length === 0) return { chats, historyChats: [], historyReadErrors: [] };
    const batch = yield* dependencies.claudeSessionMetadata
      .readWorkingDirectories(claudeChats.map(({ externalSessionId }) => externalSessionId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new HostOperationError({
              operation: "worktreeOwners.historyDependency",
              message: `Cannot check the native history of saved Claude sessions. ${cause.message}`,
              cause,
            }),
        ),
        Effect.result,
      );
    if (batch._tag === "Failure") {
      // A confirmation only warns about history, also when no history can be read.
      if (history === "required") return yield* batch.failure;
      return { chats, historyChats: [], historyReadErrors: [batch.failure.message] };
    }
    const reads = batch.success;
    const failures = claudeChats.flatMap((candidate) => {
      const read = reads.get(candidate.externalSessionId);
      if (read?.kind !== "failed") return [];
      return [
        new HostOperationError({
          operation: "worktreeOwners.historyDependency",
          message: `Cannot check the native history of saved session “${chatOwner(candidate).title}” in workspace ${candidate.workspaceName}. ${read.error.message}`,
          cause: read.error,
          details: { workspaceId: candidate.session.workspaceId, sessionId: candidate.session.id },
        }),
      ];
    });
    const [firstFailure] = failures;
    if (history === "required" && firstFailure) return yield* firstFailure;
    const historyReads = claudeChats.flatMap((candidate) => {
      const read = reads.get(candidate.externalSessionId);
      return read?.kind === "read" && read.directory !== null
        ? [{ candidate, directory: read.directory }]
        : [];
    });
    if (historyReads.length === 0)
      return {
        chats,
        historyChats: [],
        historyReadErrors: failures.map((failure) => failure.message),
      };
    const historyPaths = yield* resolveOwnerReadPaths(dependencies.ownerPaths, {
      sourcePaths: [],
      ownerPaths: historyReads.map(({ directory }) => directory),
      taskWorktrees: [],
      missingSources: "keep",
    });
    const historyChats = historyReads.filter(({ candidate, directory }) => {
      const historyPath = historyPaths.pathOf(directory);
      // Restore recreates the execution folder of an archived chat, but no other folder.
      if (candidate.session.archivedAt !== null && historyPath === candidate.executionPath)
        return false;
      return historyPath !== null && sourcePaths.has(historyPath);
    });
    return {
      chats,
      historyChats: historyChats.map(({ candidate }) => chatOwner(candidate)),
      historyReadErrors: failures.map((failure) => failure.message),
    };
  });

type OwnerWorkspace = { scope: WorkspaceSessionStoreScope; config: RepoConfig | null };
