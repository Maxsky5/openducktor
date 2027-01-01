import { withSettingsConfigMutationTestMethods } from "./settings-config-mutations";
import { unexpectedSessionImport } from "./session-import-test-doubles";
import { unexpectedTextGeneration } from "./text-generation-test-doubles";
import { unexpectedAgentAssets } from "./agent-asset-test-doubles";
import { unexpectedRuntimeQueries } from "./runtime-query-test-doubles";
import { AgentSessionLiveRegistration } from "../ports/agent-session-live-adapter-port";
import { emptyWorktreeOwners } from "@openducktor/core";
import { Effect } from "effect";
import type { WorkspaceSettingsService } from "../application/workspaces/workspace-settings-service";
import type { FilesystemPort } from "../ports/filesystem-port";
import type { MachineGitPort } from "../ports/git-port";
import type { CheckoutSettingsReads, SettingsConfigPort } from "../ports/settings-config-port";
import type { MachineWorktreeFilePort } from "../ports/worktree-file-port";
import type {
  ClaudeSessionMetadataPort,
  ClaudeWorkingDirectoryRead,
} from "../ports/claude-session-metadata-port";
import { HostOperationError } from "../effect/host-errors";
import type { TaskActivityGuardPort } from "../ports/task-activity-guard-port";
import type { TaskWorktreeOwnerReader } from "../ports/task-worktree-owner-port";
import type {
  AgentSessionLiveAdapterBinding,
  AgentSessionRuntimeAdapterPort,
} from "../ports/agent-session-live-adapter-port";

export const unexpectedEffectCall = (service: string, method: string) => () =>
  Effect.die(new Error(`Unexpected ${service} call: ${method}`));

export const unexpectedSyncCall = (service: string, method: string): never => {
  throw new Error(`Unexpected ${service} call: ${method}`);
};

export const createAgentSessionRuntimeAdapterTestDouble = (
  binding: AgentSessionLiveAdapterBinding,
  overrides: Partial<Omit<AgentSessionRuntimeAdapterPort, "binding">>,
): AgentSessionRuntimeAdapterPort => ({
  queries: unexpectedRuntimeQueries,
  sessionImport: unexpectedSessionImport,
  textGeneration: unexpectedTextGeneration,
  agentAssets: unexpectedAgentAssets(),
  sideChatFork: () => Effect.die(new Error("Unexpected side chat fork.")),
  beginGeneratedImageBatch: unexpectedEffectCall("session adapter", "beginGeneratedImageBatch"),
  releaseGeneratedImageBatch: unexpectedEffectCall("session adapter", "releaseGeneratedImageBatch"),
  describeGeneratedImages: unexpectedEffectCall("session adapter", "describeGeneratedImages"),
  resolveGeneratedImageSource: unexpectedEffectCall(
    "session adapter",
    "resolveGeneratedImageSource",
  ),
  binding:
    binding instanceof AgentSessionLiveRegistration
      ? binding
      : new AgentSessionLiveRegistration(binding, (mutation) =>
          Effect.map(mutation, ({ value }) => value),
        ),
  continueInterruptedTurn: unexpectedEffectCall("live session adapter", "continueInterruptedTurn"),
  controlGoal: unexpectedEffectCall("live session adapter", "controlGoal"),
  forkSession: unexpectedEffectCall("live session adapter", "forkSession"),
  listSnapshots: unexpectedEffectCall("live session adapter", "listSnapshots"),
  loadContext: unexpectedEffectCall("live session adapter", "loadContext"),
  readSnapshot: unexpectedEffectCall("live session adapter", "readSnapshot"),
  releaseDirectory: () => Effect.void,
  releaseRuntime: unexpectedEffectCall("live session adapter", "releaseRuntime"),
  releaseSession: unexpectedEffectCall("live session adapter", "releaseSession"),
  resolvePendingApproval: unexpectedEffectCall("live session adapter", "resolvePendingApproval"),
  replyApproval: unexpectedEffectCall("live session adapter", "replyApproval"),
  replyQuestion: unexpectedEffectCall("live session adapter", "replyQuestion"),
  resumeSession: unexpectedEffectCall("live session adapter", "resumeSession"),
  sendUserMessage: unexpectedEffectCall("live session adapter", "sendUserMessage"),
  startSession: unexpectedEffectCall("live session adapter", "startSession"),
  stopSession: unexpectedEffectCall("live session adapter", "stopSession"),
  stopBackgroundTask: unexpectedEffectCall("live session adapter", "stopBackgroundTask"),
  updateSessionModel: unexpectedEffectCall("live session adapter", "updateSessionModel"),
  updateSessionTitle: unexpectedEffectCall("live session adapter", "updateSessionTitle"),
  ...overrides,
});

export const createGitPortTestDouble = (overrides: Partial<MachineGitPort>): MachineGitPort => ({
  clone: () => Effect.die(new Error("unexpected clone")),
  cancelClone: () => Effect.die(new Error("unexpected clone cancel")),
  readPublicationTarget: unexpectedEffectCall("Git port", "readPublicationTarget"),
  inspectPublication: unexpectedEffectCall("Git port", "inspectPublication"),
  readCheckout: unexpectedEffectCall("Git port", "readCheckout"),
  abortConflict: unexpectedEffectCall("Git port", "abortConflict"),
  canonicalizePath: unexpectedEffectCall("Git port", "canonicalizePath"),
  changeSelection: unexpectedEffectCall("Git port", "changeSelection"),
  commitAll: unexpectedEffectCall("Git port", "commitAll"),
  commitStaged: unexpectedEffectCall("Git port", "commitStaged"),
  configureBranchUpstream: unexpectedEffectCall("Git port", "configureBranchUpstream"),
  createWorktree: unexpectedEffectCall("Git port", "createWorktree"),
  deleteLocalBranch: unexpectedEffectCall("Git port", "deleteLocalBranch"),
  restoreDeletedBranch: unexpectedEffectCall("Git port", "restoreDeletedBranch"),
  deleteOwnedReference: unexpectedEffectCall("Git port", "deleteOwnedReference"),
  fastForward: unexpectedEffectCall("Git port", "fastForward"),
  resetKeep: unexpectedEffectCall("Git port", "resetKeep"),
  fetchRemote: unexpectedEffectCall("Git port", "fetchRemote"),
  fetchRemoteTargetRef: unexpectedEffectCall("Git port", "fetchRemoteTargetRef"),
  // Standard clones map all remote branches into refs/remotes/<remote>/*.
  readRemoteFetchRefspecs: (_repoPath, remote) =>
    Effect.succeed([`+refs/heads/*:refs/remotes/${remote}/*`]),
  listRefTips: unexpectedEffectCall("Git port", "listRefTips"),
  listRefNames: unexpectedEffectCall("Git port", "listRefNames"),
  resolveFetchRemotes: unexpectedEffectCall("Git port", "resolveFetchRemotes"),
  countCommitsAhead: unexpectedEffectCall("Git port", "countCommitsAhead"),
  mergeTreeOids: unexpectedEffectCall("Git port", "mergeTreeOids"),
  readReflogs: unexpectedEffectCall("Git port", "readReflogs"),
  getTrackedUpstreamReference: unexpectedEffectCall("Git port", "getTrackedUpstreamReference"),
  getTrackedUpstreamTarget: unexpectedEffectCall("Git port", "getTrackedUpstreamTarget"),
  getTrackingBranch: unexpectedEffectCall("Git port", "getTrackingBranch"),
  readBranchUpstream: unexpectedEffectCall("Git port", "readBranchUpstream"),
  compareCommits: unexpectedEffectCall("Git port", "compareCommits"),
  readOperationInProgress: unexpectedEffectCall("Git port", "readOperationInProgress"),
  findIgnoredPathInUpdate: unexpectedEffectCall("Git port", "findIgnoredPathInUpdate"),
  hasChangedSubmodule: unexpectedEffectCall("Git port", "hasChangedSubmodule"),
  fastForwardUnattended: unexpectedEffectCall("Git port", "fastForwardUnattended"),
  getCurrentBranch: unexpectedEffectCall("Git port", "getCurrentBranch"),
  getFilePatch: unexpectedEffectCall("Git port", "getFilePatch"),
  getHistoryPage: unexpectedEffectCall("Git port", "getHistoryPage"),
  getLocalChanges: unexpectedEffectCall("Git port", "getLocalChanges"),
  getStatus: unexpectedEffectCall("Git port", "getStatus"),
  getWorktreeStatusData: unexpectedEffectCall("Git port", "getWorktreeStatusData"),
  isMergeIncluded: unexpectedEffectCall("Git port", "isMergeIncluded"),
  isAncestor: unexpectedEffectCall("Git port", "isAncestor"),
  isBranchIncluded: unexpectedEffectCall("Git port", "isBranchIncluded"),
  isGitRepository: unexpectedEffectCall("Git port", "isGitRepository"),
  isRegisteredWorktree: unexpectedEffectCall("Git port", "isRegisteredWorktree"),
  listBranches: unexpectedEffectCall("Git port", "listBranches"),
  listChangedFiles: unexpectedEffectCall("Git port", "listChangedFiles"),
  getFileTreeContext: unexpectedEffectCall("Git port", "getFileTreeContext"),
  releaseReadCaptures: () => Effect.void,
  listFileRegions: unexpectedEffectCall("Git port", "listFileRegions"),
  listTrackedPaths: unexpectedEffectCall("Git port", "listTrackedPaths"),
  listFiles: unexpectedEffectCall("Git port", "listFiles"),
  listRemotes: unexpectedEffectCall("Git port", "listRemotes"),
  listRemoteNames: unexpectedEffectCall("Git port", "listRemoteNames"),
  readBranchRefs: unexpectedEffectCall("Git port", "readBranchRefs"),
  listRemoteEndpoints: unexpectedEffectCall("Git port", "listRemoteEndpoints"),
  listWorktrees: unexpectedEffectCall("Git port", "listWorktrees"),
  confirmWorktree: unexpectedEffectCall("Git port", "confirmWorktree"),
  hasGitEntry: unexpectedEffectCall("Git port", "hasGitEntry"),
  mergeBranch: unexpectedEffectCall("Git port", "mergeBranch"),
  pullBranch: unexpectedEffectCall("Git port", "pullBranch"),
  pushBranch: unexpectedEffectCall("Git port", "pushBranch"),
  pushBoundPublication: unexpectedEffectCall("Git port", "pushBoundPublication"),
  rebaseAbort: unexpectedEffectCall("Git port", "rebaseAbort"),
  rebaseBranch: unexpectedEffectCall("Git port", "rebaseBranch"),
  referenceExists: unexpectedEffectCall("Git port", "referenceExists"),
  removeWorktree: unexpectedEffectCall("Git port", "removeWorktree"),
  restoreWorktreeToReference: unexpectedEffectCall("Git port", "restoreWorktreeToReference"),
  suggestedSquashCommitMessage: unexpectedEffectCall("Git port", "suggestedSquashCommitMessage"),
  switchBranch: unexpectedEffectCall("Git port", "switchBranch"),
  ...overrides,
});

export const createFilesystemPortTestDouble = (
  overrides: Partial<FilesystemPort>,
): FilesystemPort => ({
  homeDirectory: () => unexpectedSyncCall("filesystem", "homeDirectory"),
  canonicalize: unexpectedEffectCall("filesystem", "canonicalize"),
  readDirectory: unexpectedEffectCall("filesystem", "readDirectory"),
  readFileBytes: unexpectedEffectCall("filesystem", "readFileBytes"),
  readFileSnapshot: unexpectedEffectCall("filesystem", "readFileSnapshot"),
  replaceFileBytes: unexpectedEffectCall("filesystem", "replaceFileBytes"),
  stat: unexpectedEffectCall("filesystem", "stat"),
  exists: unexpectedEffectCall("filesystem", "exists"),
  join: () => unexpectedSyncCall("filesystem", "join"),
  relative: () => unexpectedSyncCall("filesystem", "relative"),
  parent: () => unexpectedSyncCall("filesystem", "parent"),
  extension: () => unexpectedSyncCall("filesystem", "extension"),
  ...overrides,
});

/** A filesystem with only `existingPaths`. Each existing path is its own canonical path. */
export const createExistingPathsFilesystemTestDouble = (
  existingPaths: ReadonlySet<string>,
): FilesystemPort =>
  createFilesystemPortTestDouble({
    canonicalize: (path: string) =>
      existingPaths.has(path)
        ? Effect.succeed(path)
        : Effect.fail(
            new HostOperationError({
              operation: "test.canonicalize",
              message: `Path does not exist: ${path}`,
              cause: Object.assign(new Error("No such file or directory"), { code: "ENOENT" }),
              details: { path },
            }),
          ),
    exists: (path: string) => Effect.succeed(existingPaths.has(path)),
    join: (...paths: string[]) => paths.join("/").replaceAll(/\/+/g, "/"),
  });

/** The settings of a test server. A method that the test does not give fails each call. */
export const createSettingsConfigTestDouble = (
  overrides: Partial<SettingsConfigPort>,
): SettingsConfigPort =>
  withSettingsConfigMutationTestMethods({
    readConfig: unexpectedEffectCall("settings config", "readConfig"),
    updateConfig: unexpectedEffectCall("settings config", "updateConfig"),
    ...overrides,
  });

/** Settings reads with the values of the runner, which fail unless given. */
export const createCheckoutSettingsTestDouble = (
  overrides: Partial<CheckoutSettingsReads>,
): CheckoutSettingsReads => ({
  readConfig: unexpectedEffectCall("checkout settings", "readConfig"),
  readWorkspaceCatalogSnapshot: unexpectedEffectCall(
    "checkout settings",
    "readWorkspaceCatalogSnapshot",
  ),
  ...overrides,
});

export const createWorkspaceSettingsServiceTestDouble = (
  overrides: Partial<WorkspaceSettingsService>,
): WorkspaceSettingsService => ({
  listCustomAgentRoles: unexpectedEffectCall("workspace settings service", "listCustomAgentRoles"),
  createCustomAgentRole: unexpectedEffectCall(
    "workspace settings service",
    "createCustomAgentRole",
  ),
  updateCustomAgentRole: unexpectedEffectCall(
    "workspace settings service",
    "updateCustomAgentRole",
  ),
  deleteCustomAgentRole: unexpectedEffectCall(
    "workspace settings service",
    "deleteCustomAgentRole",
  ),
  addWorkspace: unexpectedEffectCall("workspace settings service", "addWorkspace"),
  beginWorkspaceRemoval: unexpectedEffectCall(
    "workspace settings service",
    "beginWorkspaceRemoval",
  ),
  closeWorkspace: unexpectedEffectCall("workspace settings service", "closeWorkspace"),
  readRepoSettings: unexpectedEffectCall("workspace settings service", "readRepoSettings"),
  getEffectiveRepoConfig: unexpectedEffectCall(
    "workspace settings service",
    "getEffectiveRepoConfig",
  ),
  changeSharedFilesTrust: unexpectedEffectCall(
    "workspace settings service",
    "changeSharedFilesTrust",
  ),
  getLocalRepoConfig: unexpectedEffectCall("workspace settings service", "getLocalRepoConfig"),
  readPendingRemovalWorktree: unexpectedEffectCall(
    "workspace settings service",
    "readPendingRemovalWorktree",
  ),
  getLocalRepoConfigByRepoPath: unexpectedEffectCall(
    "workspace settings service",
    "getLocalRepoConfigByRepoPath",
  ),
  getSettingsSnapshot: unexpectedEffectCall("workspace settings service", "getSettingsSnapshot"),
  getWorkspaceCatalog: unexpectedEffectCall("workspace settings service", "getWorkspaceCatalog"),
  listWorkspaces: unexpectedEffectCall("workspace settings service", "listWorkspaces"),
  recordWorkspaceRemovalProgress: unexpectedEffectCall(
    "workspace settings service",
    "recordWorkspaceRemovalProgress",
  ),
  removeWorkspaceRegistration: unexpectedEffectCall(
    "workspace settings service",
    "removeWorkspaceRegistration",
  ),
  reopenWorkspace: unexpectedEffectCall("workspace settings service", "reopenWorkspace"),
  reorderWorkspaces: unexpectedEffectCall("workspace settings service", "reorderWorkspaces"),
  replaceAgentStudioState: unexpectedEffectCall(
    "workspace settings service",
    "replaceAgentStudioState",
  ),
  applyAgentStudioStateAction: unexpectedEffectCall(
    "workspace settings service",
    "applyAgentStudioStateAction",
  ),
  resolveWorkspacePath: unexpectedEffectCall("workspace settings service", "resolveWorkspacePath"),
  saveSettingsSnapshotWith: unexpectedEffectCall(
    "workspace settings service",
    "saveSettingsSnapshotWith",
  ),
  prepareSettingsSnapshot: unexpectedEffectCall(
    "workspace settings service",
    "prepareSettingsSnapshot",
  ),
  selectWorkspace: unexpectedEffectCall("workspace settings service", "selectWorkspace"),
  getTheme: unexpectedEffectCall("workspace settings service", "getTheme"),
  setTheme: unexpectedEffectCall("workspace settings service", "setTheme"),
  updateAgentModelFavorites: unexpectedEffectCall(
    "workspace settings service",
    "updateAgentModelFavorites",
  ),
  updateKanbanTaskCardView: unexpectedEffectCall(
    "workspace settings service",
    "updateKanbanTaskCardView",
  ),
  updateSidebarSessionGrouping: unexpectedEffectCall(
    "workspace settings service",
    "updateSidebarSessionGrouping",
  ),
  updateRepoGitConfig: unexpectedEffectCall("workspace settings service", "updateRepoGitConfig"),
  readRemoteAccessSettings: unexpectedEffectCall(
    "workspace settings service",
    "readRemoteAccessSettings",
  ),
  saveRemoteAccessSettings: unexpectedEffectCall(
    "workspace settings service",
    "saveRemoteAccessSettings",
  ),
  ...overrides,
});

export const createWorktreeFilePortTestDouble = (
  overrides: Partial<MachineWorktreeFilePort>,
): MachineWorktreeFilePort => ({
  copyConfiguredPaths: unexpectedEffectCall("worktree file port", "copyConfiguredPaths"),
  // Each existing folder is a checkout.
  countLeftoverFiles: () => Effect.succeed(null),
  ensureDirectory: unexpectedEffectCall("worktree file port", "ensureDirectory"),
  pathIsWithinRoot: unexpectedEffectCall("worktree file port", "pathIsWithinRoot"),
  resolveWorktreeRemovalPath: unexpectedEffectCall(
    "worktree file port",
    "resolveWorktreeRemovalPath",
  ),
  prepareWorktreeAliasRemoval: unexpectedEffectCall(
    "worktree file port",
    "prepareWorktreeAliasRemoval",
  ),
  removePathIfPresent: unexpectedEffectCall("worktree file port", "removePathIfPresent"),
  resolvePathWithinRoot: unexpectedEffectCall("worktree file port", "resolvePathWithinRoot"),
  resolveWorktreePath: () => unexpectedSyncCall("worktree file port", "resolveWorktreePath"),
  ...overrides,
});

/** A guard of a task without a handoff and sessions. A probe or a stop of sessions fails. */
export const noTaskSessionsGuard: TaskActivityGuardPort = {
  ensureNoUnresolvedHandoff: () => Effect.void,
  countLiveSessions: unexpectedEffectCall("task activity guard", "countLiveSessions"),
  cleanupTaskSessions: ({ taskSessions }) =>
    taskSessions.every(({ sessions }) => sessions.length === 0)
      ? Effect.succeed({ stoppedSessionCount: 0 })
      : Effect.die(new Error("Unexpected task sessions to stop.")),
};

/** No other owner needs a task worktree, so task cleanup can remove every task worktree. */
export const noWorktreeOwners: TaskWorktreeOwnerReader = {
  readOwners: () => Effect.succeed({ owners: emptyWorktreeOwners(), historyReadErrors: [] }),
};

/**
 * A Claude metadata port. `read` answers the history directory of each session. Without it, a
 * read fails the test.
 */
export const createClaudeSessionMetadataTestDouble = (
  read?: (externalSessionId: string) => Effect.Effect<string | null, HostOperationError>,
): ClaudeSessionMetadataPort => ({
  readWorkingDirectories: read
    ? (externalSessionIds) =>
        Effect.forEach(externalSessionIds, (id) =>
          read(id).pipe(
            Effect.map((directory): ClaudeWorkingDirectoryRead => ({ kind: "read", directory })),
            Effect.catch((error) =>
              Effect.succeed<ClaudeWorkingDirectoryRead>({ kind: "failed", error }),
            ),
            Effect.map((entry) => [id, entry] as const),
          ),
        ).pipe(Effect.map((entries) => new Map(entries)))
    : unexpectedEffectCall("Claude session metadata", "readWorkingDirectories"),
});

/** Goal rules that allow every goal command, for tests that do not check runtime versions. */
export const allowAllGoalCommands = {
  blockedReason: () => Effect.succeed(null),
} satisfies Pick<
  import("../application/agent-sessions/session-goal-rules").SessionGoalRules,
  "blockedReason"
>;
