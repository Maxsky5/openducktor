import { Effect } from "effect";
import { selectedRunner } from "../../../ports/runner-registry-port";
import type { RunnerCallsPort } from "../../../ports/runner-port";
import type { ServerRunnerSettingsReadPort } from "../../../ports/runner-settings-port";
import { createRemoteAgentSessionLive } from "./remote-agent-session-live";
import { createRemoteBrowserTabs, createRemoteHtmlPreviews } from "./remote-browser";
import {
  createRemoteFilesystemPort,
  createRemoteRepositoryFilesPort,
  createRemoteWorktreeFilePort,
} from "./remote-file-ports";
import {
  createRemoteFetch,
  createRemoteGitPort,
  createRemoteTargetBranchUpdates,
} from "./remote-git-port";
import { createRemoteRolePolicies } from "./remote-role-policies";
import { createRemoteRunnerLifecycle } from "./remote-runner-lifecycle";
import {
  createRemoteRunnerSettings,
  createRemoteTaskBranchClaims,
  createRemoteWorkspaceCheckouts,
} from "./remote-runner-store";
import {
  createRemoteRuntimeSettingsChanges,
  createRemoteTextGeneration,
} from "./remote-runtime-host";
import { createServerRuntimeLink } from "./remote-runtime-ports";
import { createRemoteRuntimeProfileSettings, createRemoteUsage } from "./remote-runtime-settings";
import { createRemoteSessionFacts } from "./remote-session-facts";
import { createRemoteSessionFolders } from "./remote-session-folders";
import { createRemoteSessionMcp } from "./remote-session-mcp";
import { createServerSessionToolLink } from "./remote-session-tools";
import { createRemoteSessionWorktreeRemoval } from "./remote-session-worktree-removal";
import { createRemoteTaskCleanup } from "./remote-task-cleanup";
import { createRemoteTaskGit, createRemoteTaskMergeGit } from "./remote-task-git";
import { createServerWorkspaceToolLink } from "./remote-workspace-tools";
import { createRemoteCheckoutReads, createRemoteWorktreeStart } from "./remote-worktree-start";
import { createWorkStartGuardRelay } from "./work-start-guard-relay";

/**
 * Builds each remote port of the server once. Each port has the type of the local port, or the
 * part of it that the server calls, and each of its methods calls runner operations.
 */
export const createServerRunnerPorts = ({
  runner,
  relayCommand,
  awaitJournalApplied,
}: RunnerCallsPort) => {
  const capabilities = Effect.map(selectedRunner, ({ capabilities }) => new Set(capabilities));
  return {
    /** The start and the stop phases of the runner. */
    lifecycle: createRemoteRunnerLifecycle(runner),
    /** Sends a client command that runs on the runner, and returns its result unchanged. */
    relayCommand,
    inspectPlacement: ({ workspaceId, taskId }: { workspaceId: string; taskId: string }) =>
      runner.invoke("placement.inspect", { workspaceId, taskId }),
    cloneCheckout: (url: string, destination: string) =>
      runner.invoke("checkouts.clone", { url, destination }),
    filesystem: createRemoteFilesystemPort(runner),
    git: createRemoteGitPort(runner, capabilities),
    /** The shared fetch of the runner, which its Git panel also uses. */
    remoteFetch: createRemoteFetch(runner),
    targetBranches: createRemoteTargetBranchUpdates(runner),
    worktreeFiles: createRemoteWorktreeFilePort(runner),
    repositoryFiles: createRemoteRepositoryFilesPort(runner),
    /** The runner store. The server reaches it only through runner operations. */
    runnerSettings: createRemoteRunnerSettings(runner),
    checkouts: createRemoteWorkspaceCheckouts(runner),
    taskBranchClaims: createRemoteTaskBranchClaims(runner),
    /** The live sessions of the runner, with the work start checks of the server. */
    live: createRemoteAgentSessionLive(runner, createWorkStartGuardRelay(runner), capabilities),
    /** The role policies that the live sessions of the runner keep. */
    rolePolicies: createRemoteRolePolicies(runner),
    /** The shared runtimes, the runtime reads, and the worktree gates of the runner. */
    runtimes: createServerRuntimeLink(runner),
    runtimeHost: {
      settingsChanges: createRemoteRuntimeSettingsChanges(runner),
      textGeneration: createRemoteTextGeneration(runner),
    },
    runtimeProfiles: createRemoteRuntimeProfileSettings(runner),
    usage: createRemoteUsage(runner),
    workspaceTools: createServerWorkspaceToolLink(runner),
    /** The runtime admission, the session import reads, and the Claude metadata of the runner. */
    sessionTools: createServerSessionToolLink(runner),
    /** The session fact journal of the runner. */
    sessionFacts: createRemoteSessionFacts(runner, awaitJournalApplied),
    /** The native MCP files of each session folder. */
    sessionMcp: createRemoteSessionMcp(runner),
    /** The runner reads a checkout and starts a worktree in one operation for each step. */
    checkoutReads: createRemoteCheckoutReads(runner),
    worktreeStart: createRemoteWorktreeStart(runner, capabilities),
    sessionFolders: createRemoteSessionFolders(runner, capabilities),
    sessionWorktrees: createRemoteSessionWorktreeRemoval(runner, capabilities),
    /** The runner runs the Git and path steps of task cleanup in one operation for each step. */
    taskCleanup: createRemoteTaskCleanup(runner),
    taskGit: createRemoteTaskGit(runner),
    taskMergeGit: createRemoteTaskMergeGit(runner),
    browserTabs: createRemoteBrowserTabs(runner),
    htmlPreviews: createRemoteHtmlPreviews(runner),
  };
};

/** The remote ports of the server, which reach the runner only through the runner link. */
export type ServerRunnerPorts = ReturnType<typeof createServerRunnerPorts> & {
  runnerSettings: ServerRunnerSettingsReadPort;
};
