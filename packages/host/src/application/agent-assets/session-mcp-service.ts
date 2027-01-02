import {
  defaultRuntimeProfileId,
  isNoProjectWorkspace,
  type RepoConfig,
  type RuntimeKind,
  type RuntimeProfileId,
  type SessionMcpNotice,
  type SessionMcpOptionsInput,
  type SessionMcpOptionsResponse,
  type SessionMcpServerOverrides,
  type WorkspaceRef,
} from "@openducktor/contracts";
import type { AgentSessionMcpLaunchPlan, AgentSessionMcpOverride } from "@openducktor/core";
import { Effect } from "effect";
import { requireCheckout } from "../../domain/workspace-checkout";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import type { AgentSessionLiveAdapterScope } from "../../ports/agent-session-live-adapter-port";
import type { GitPort } from "../../ports/git-port";
import type { RuntimeAgentAssetPort } from "../../ports/runtime-agent-asset-port";
import type { MachineSessionFoldersPort } from "../../ports/session-folders-port";
import {
  classifyWorkspaceCheckout,
  type WorkspaceCheckoutGitPort,
} from "../git/workspace-checkout";
import type { WorktreeStartPort } from "../../ports/worktree-start-port";

export type SessionMcpGitPort = Pick<GitPort, "canonicalizePath"> & WorkspaceCheckoutGitPort;

/** The folder of a session in a workspace checkout of the runner, with its saved overrides. */
type SessionMcpResolveInput = {
  readonly workspaceId: string;
  readonly runtimeKind: RuntimeKind;
  readonly runtimeProfileId?: RuntimeProfileId | undefined;
  /** Null only for a No project session without a folder. It reads only the user servers. */
  readonly sessionDirectory: string | null;
  readonly overrides?: SessionMcpServerOverrides | undefined;
};

type Dependencies = {
  runtimeRegistry: {
    requireReady: (profileId: RuntimeProfileId) => Effect.Effect<object, HostError>;
  };
  adapterRegistry: {
    resolveForScope(
      scope: Pick<AgentSessionLiveAdapterScope, "runtimeKind" | "runtimeProfileId">,
    ): Effect.Effect<{ readonly agentAssets: RuntimeAgentAssetPort }, HostError>;
  };
  settings: {
    /** The saved workspace of a scope. It fails when the workspace no longer matches the scope. */
    getLocalRepoConfig(
      workspace: WorkspaceRef,
    ): Effect.Effect<Pick<RepoConfig, "workspaceId" | "checkouts">, HostError>;
  };
  /** Resolves the task worktree of a session start on this runner. */
  taskTargets: Pick<WorktreeStartPort, "resolveTaskTarget">;
  git: SessionMcpGitPort;
  sessionFolders: Pick<MachineSessionFoldersPort, "dataFolder" | "requireFolder">;
  homeDirectory: () => string | null;
};

/** The folders of one MCP read. `repoRoot` is null in No project, which has only user servers. */
type SessionMcpFolders = { repoRoot: string | null; sessionDirectory: string };

export type StrictSessionMcpResolution = {
  readonly effectiveOverrides?: SessionMcpServerOverrides | undefined;
  readonly notices: ReadonlyArray<SessionMcpNotice>;
  readonly plan?: AgentSessionMcpLaunchPlan | undefined;
};

export type LenientSessionMcpResolution = {
  readonly prunedOverrides?: SessionMcpServerOverrides | undefined;
  readonly changed: boolean;
  readonly notices: ReadonlyArray<SessionMcpNotice>;
  readonly plan?: AgentSessionMcpLaunchPlan | undefined;
};

const REMOVED_MCP_SERVER_NOTICE =
  "This server is no longer configured in native MCP files. The saved override was removed.";

export type SessionMcpService = ReturnType<typeof createSessionMcpService>;

/**
 * Validates that `workingDirectory` is the workspace's main checkout or one of its registered
 * worktrees. Returns the canonical directory path.
 */
export const resolveWorkspaceSessionDirectory = (
  git: SessionMcpGitPort,
  repoPath: string,
  workingDirectory: string | null | undefined,
): Effect.Effect<{ canonicalRepoPath: string; sessionDirectory: string }, HostError> =>
  Effect.gen(function* () {
    const canonicalRepoPath = yield* git.canonicalizePath(repoPath);
    if (!workingDirectory) {
      return { canonicalRepoPath, sessionDirectory: canonicalRepoPath };
    }
    const canonicalDirectory = yield* git.canonicalizePath(workingDirectory);
    const checkout = yield* classifyWorkspaceCheckout(git, {
      canonicalRepoPath,
      canonicalDirectory,
    });
    if (checkout === "local_repo_root" || checkout === "local_worktree") {
      return { canonicalRepoPath, sessionDirectory: canonicalDirectory };
    }
    return yield* new HostValidationError({
      field: "workingDirectory",
      message: `Directory ${workingDirectory} is not the main checkout or a registered worktree of ${repoPath}.`,
    });
  });

export const createSessionMcpService = (dependencies: Dependencies) => {
  const requireHomeDir = (): Effect.Effect<string, HostError> => {
    const homeDir = dependencies.homeDirectory();
    if (!homeDir) {
      return Effect.fail(
        new HostValidationError({
          field: "home",
          message: "The host has no home folder, so it cannot read user-level MCP server configs.",
        }),
      );
    }
    return Effect.succeed(homeDir);
  };

  /** The folder of a No project session. Without one, the read uses the data folder. */
  const noProjectFolders = (workingDirectory: string | null) =>
    (workingDirectory === null
      ? dependencies.sessionFolders.dataFolder()
      : dependencies.sessionFolders.requireFolder(workingDirectory)
    ).pipe(
      Effect.map((sessionDirectory): SessionMcpFolders => ({ repoRoot: null, sessionDirectory })),
    );

  const resolveTargetDirectory = (
    input: SessionMcpOptionsInput,
  ): Effect.Effect<SessionMcpFolders, HostError> =>
    Effect.gen(function* () {
      if (isNoProjectWorkspace(input.workspace.workspaceId) && "workingDirectory" in input.target)
        return yield* noProjectFolders(input.target.workingDirectory);
      const repoConfig = yield* dependencies.settings.getLocalRepoConfig(input.workspace);
      const { repoPath } = yield* requireCheckout(repoConfig);
      if ("workingDirectory" in input.target) {
        const { canonicalRepoPath, sessionDirectory } = yield* resolveWorkspaceSessionDirectory(
          dependencies.git,
          repoPath,
          input.target.workingDirectory,
        );
        return { repoRoot: canonicalRepoPath, sessionDirectory };
      }
      const canonicalRepoPath = yield* dependencies.git.canonicalizePath(repoPath);
      const { worktreePath, worktreeExists } = yield* dependencies.taskTargets.resolveTaskTarget({
        workspaceId: repoConfig.workspaceId,
        taskId: input.target.taskId,
        role: input.target.role,
        targetWorkingDirectory: null,
      });
      const sessionDirectory = worktreeExists
        ? yield* dependencies.git.canonicalizePath(worktreePath)
        : canonicalRepoPath;
      return { repoRoot: canonicalRepoPath, sessionDirectory };
    });

  const resolveSessionFolders = ({
    workspaceId,
    sessionDirectory,
  }: SessionMcpResolveInput): Effect.Effect<SessionMcpFolders, HostError> =>
    isNoProjectWorkspace(workspaceId)
      ? noProjectFolders(sessionDirectory)
      : Effect.gen(function* () {
          if (sessionDirectory === null)
            return yield* new HostValidationError({
              field: "sessionDirectory",
              message: "This session has no working folder. Archive it and start a new session.",
            });
          const repoConfig = yield* dependencies.settings.getLocalRepoConfig({ workspaceId });
          const { repoPath } = yield* requireCheckout(repoConfig);
          return {
            repoRoot: yield* dependencies.git.canonicalizePath(repoPath),
            sessionDirectory: yield* dependencies.git.canonicalizePath(sessionDirectory),
          };
        });

  const resolveOverrides = (
    input: SessionMcpResolveInput & {
      readonly mode: "strict" | "lenient";
      readonly inheritedOverrides?: SessionMcpServerOverrides | undefined;
      readonly onRuntimeFailure: "fail" | "notice";
    },
  ) =>
    Effect.gen(function* () {
      if (!input.overrides || Object.keys(input.overrides).length === 0) {
        return { overrides: undefined, changed: false, notices: [], plan: undefined };
      }
      const homeDir = yield* requireHomeDir();
      const { repoRoot, sessionDirectory: canonicalSessionDir } =
        yield* resolveSessionFolders(input);
      const { agentAssets } = yield* dependencies.adapterRegistry.resolveForScope({
        runtimeKind: input.runtimeKind,
        runtimeProfileId: input.runtimeProfileId ?? defaultRuntimeProfileId(input.runtimeKind),
      });
      const result = yield* agentAssets.sessionMcpServers({
        roots: { homeDir, repoRoot },
        sessionDirectory: canonicalSessionDir,
        catalog: false,
      });
      const byName = new Map(result.servers.map((entry) => [entry.option.name, entry]));

      const kept: Record<string, boolean> = {};
      const notices: SessionMcpNotice[] = [];
      const actions: AgentSessionMcpOverride[] = [];
      let changed = false;

      for (const [name, desired] of Object.entries(input.overrides)) {
        const tolerateInvalid =
          input.mode === "lenient" ||
          (input.inheritedOverrides !== undefined && input.inheritedOverrides[name] === desired);
        const entry = byName.get(name);
        if (!entry) {
          if (tolerateInvalid) {
            changed = true;
            notices.push({ serverName: name, reason: REMOVED_MCP_SERVER_NOTICE });
            continue;
          }
          return yield* new HostValidationError({
            field: "mcpServerOverrides",
            message: `MCP server '${name}' is not configured for ${canonicalSessionDir}.`,
          });
        }
        if (entry.option.lockedReason !== null) {
          if (tolerateInvalid) {
            kept[name] = desired;
            if (desired !== entry.option.defaultEnabled) {
              notices.push({ serverName: name, reason: entry.option.lockedReason });
            }
            continue;
          }
          return yield* new HostValidationError({
            field: "mcpServerOverrides",
            message: `MCP server '${name}' cannot be changed for this session: ${entry.option.lockedReason}`,
          });
        }
        if (input.mode === "lenient") kept[name] = desired;
        if (desired === entry.option.defaultEnabled) continue;
        kept[name] = desired;
        actions.push({
          name,
          enabled: desired,
          definition: desired ? entry.definition : null,
        });
      }

      return {
        overrides: Object.keys(kept).length > 0 ? kept : undefined,
        changed,
        notices,
        plan:
          actions.length > 0
            ? { overrides: actions, onRuntimeFailure: input.onRuntimeFailure }
            : undefined,
      };
    });

  return {
    options: (input: SessionMcpOptionsInput): Effect.Effect<SessionMcpOptionsResponse, HostError> =>
      Effect.gen(function* () {
        const homeDir = yield* requireHomeDir();
        const { repoRoot, sessionDirectory } = yield* resolveTargetDirectory(input);
        const runtimeProfileId =
          input.runtimeProfileId ?? defaultRuntimeProfileId(input.runtimeKind);
        yield* dependencies.runtimeRegistry.requireReady(runtimeProfileId);
        const { agentAssets } = yield* dependencies.adapterRegistry.resolveForScope({
          runtimeKind: input.runtimeKind,
          runtimeProfileId,
        });
        const result = yield* agentAssets.sessionMcpServers({
          roots: { homeDir, repoRoot },
          sessionDirectory,
          catalog: true,
        });
        return {
          runtimeKind: input.runtimeKind,
          workingDirectory: sessionDirectory,
          servers: result.servers.map((entry) => entry.option),
          note: result.note,
        };
      }),

    resolveStrict: (
      input: SessionMcpResolveInput & {
        readonly inheritedOverrides?: SessionMcpServerOverrides | undefined;
      },
    ): Effect.Effect<StrictSessionMcpResolution, HostError> =>
      resolveOverrides({ ...input, mode: "strict", onRuntimeFailure: "fail" }).pipe(
        Effect.map(({ overrides, notices, plan }) => ({
          effectiveOverrides: overrides,
          notices,
          plan,
        })),
      ),

    resolveLenient: (
      input: SessionMcpResolveInput & {
        readonly onRuntimeFailure?: "fail" | "notice" | undefined;
      },
    ): Effect.Effect<LenientSessionMcpResolution, HostError> =>
      resolveOverrides({
        ...input,
        mode: "lenient",
        onRuntimeFailure: input.onRuntimeFailure ?? "notice",
      }).pipe(
        Effect.map(({ overrides, changed, notices, plan }) => ({
          prunedOverrides: overrides,
          changed,
          notices,
          plan,
        })),
      ),
  };
};
