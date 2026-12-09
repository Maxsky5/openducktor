import {
  defaultRuntimeProfileId,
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
import { workspaceMatchesScope, workspaceScopeMismatch } from "../../domain/workspace-scope";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import type { AgentSessionLiveAdapterScope } from "../../ports/agent-session-live-adapter-port";
import type { GitPort } from "../../ports/git-port";
import type { RuntimeAgentAssetPort } from "../../ports/runtime-agent-asset-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import {
  classifyWorkspaceCheckout,
  type WorkspaceCheckoutGitPort,
} from "../git/workspace-checkout";
import { resolveTaskSessionStartTarget } from "../tasks/worktrees/task-session-start-target";

export type SessionMcpGitPort = Pick<GitPort, "canonicalizePath"> & WorkspaceCheckoutGitPort;

type Dependencies = {
  runtimeRegistry: {
    requireReady: (profileId: RuntimeProfileId) => Effect.Effect<object, HostError>;
  };
  adapterRegistry: {
    resolveForScope: (
      scope: AgentSessionLiveAdapterScope,
    ) => Effect.Effect<{ readonly agentAssets: RuntimeAgentAssetPort }, HostError>;
  };
  settings: {
    getLocalRepoConfig(
      workspace: WorkspaceRef,
    ): Effect.Effect<Pick<RepoConfig, "workspaceId" | "repoPath" | "worktreeBasePath">, HostError>;
  };
  settingsConfig: SettingsConfigPort;
  git: GitPort;
  homeDirectory: () => string | null;
};

export type StrictSessionMcpResolution = {
  readonly effectiveOverrides: SessionMcpServerOverrides | undefined;
  readonly notices: ReadonlyArray<SessionMcpNotice>;
  readonly plan: AgentSessionMcpLaunchPlan | undefined;
};

export type LenientSessionMcpResolution = {
  readonly prunedOverrides: SessionMcpServerOverrides | undefined;
  readonly changed: boolean;
  readonly notices: ReadonlyArray<SessionMcpNotice>;
  readonly plan: AgentSessionMcpLaunchPlan | undefined;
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

  const resolveTargetDirectory = (
    input: SessionMcpOptionsInput,
  ): Effect.Effect<{ canonicalRepoPath: string; sessionDirectory: string }, HostError> =>
    Effect.gen(function* () {
      const repoConfig = yield* dependencies.settings.getLocalRepoConfig(input.workspace);
      if (!workspaceMatchesScope(input.workspace, repoConfig)) {
        return yield* workspaceScopeMismatch();
      }
      if ("workingDirectory" in input.target) {
        return yield* resolveWorkspaceSessionDirectory(
          dependencies.git,
          repoConfig.repoPath,
          input.target.workingDirectory,
        );
      }
      const canonicalRepoPath = yield* dependencies.git.canonicalizePath(repoConfig.repoPath);
      const { worktreePath } = yield* resolveTaskSessionStartTarget({
        settingsConfig: dependencies.settingsConfig,
        gitPort: dependencies.git,
        repoConfig,
        taskId: input.target.taskId,
        role: input.target.role,
      });
      const exists = yield* dependencies.settingsConfig.pathExists(worktreePath);
      const sessionDirectory = exists
        ? yield* dependencies.git.canonicalizePath(worktreePath)
        : canonicalRepoPath;
      return { canonicalRepoPath, sessionDirectory };
    });

  const resolveOverrides = (input: {
    readonly repoPath: string;
    readonly runtimeKind: RuntimeKind;
    readonly runtimeProfileId?: RuntimeProfileId | undefined;
    readonly sessionDirectory: string;
    readonly overrides: SessionMcpServerOverrides | undefined;
    readonly mode: "strict" | "lenient";
    readonly inheritedOverrides?: SessionMcpServerOverrides | undefined;
    readonly onRuntimeFailure: "fail" | "notice";
  }) =>
    Effect.gen(function* () {
      if (!input.overrides || Object.keys(input.overrides).length === 0) {
        return { overrides: undefined, changed: false, notices: [], plan: undefined };
      }
      const homeDir = yield* requireHomeDir();
      const canonicalRepoPath = yield* dependencies.git.canonicalizePath(input.repoPath);
      const canonicalSessionDir = yield* dependencies.git.canonicalizePath(input.sessionDirectory);
      const { agentAssets } = yield* dependencies.adapterRegistry.resolveForScope({
        repoPath: canonicalRepoPath,
        runtimeKind: input.runtimeKind,
        runtimeProfileId: input.runtimeProfileId ?? defaultRuntimeProfileId(input.runtimeKind),
      });
      const result = yield* agentAssets.sessionMcpServers({
        roots: { homeDir, repoRoot: canonicalRepoPath },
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
        const { canonicalRepoPath, sessionDirectory } = yield* resolveTargetDirectory(input);
        const runtimeProfileId =
          input.runtimeProfileId ?? defaultRuntimeProfileId(input.runtimeKind);
        yield* dependencies.runtimeRegistry.requireReady(runtimeProfileId);
        const { agentAssets } = yield* dependencies.adapterRegistry.resolveForScope({
          repoPath: canonicalRepoPath,
          runtimeKind: input.runtimeKind,
          runtimeProfileId,
        });
        const result = yield* agentAssets.sessionMcpServers({
          roots: { homeDir, repoRoot: canonicalRepoPath },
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

    resolveStrict: (input: {
      readonly repoPath: string;
      readonly runtimeKind: RuntimeKind;
      readonly runtimeProfileId?: RuntimeProfileId | undefined;
      readonly sessionDirectory: string;
      readonly overrides: SessionMcpServerOverrides | undefined;
      readonly inheritedOverrides?: SessionMcpServerOverrides | undefined;
    }): Effect.Effect<StrictSessionMcpResolution, HostError> =>
      resolveOverrides({ ...input, mode: "strict", onRuntimeFailure: "fail" }).pipe(
        Effect.map(({ overrides, notices, plan }) => ({
          effectiveOverrides: overrides,
          notices,
          plan,
        })),
      ),

    resolveLenient: (input: {
      readonly repoPath: string;
      readonly runtimeKind: RuntimeKind;
      readonly runtimeProfileId?: RuntimeProfileId | undefined;
      readonly sessionDirectory: string;
      readonly overrides: SessionMcpServerOverrides | undefined;
      readonly onRuntimeFailure?: "fail" | "notice" | undefined;
    }): Effect.Effect<LenientSessionMcpResolution, HostError> =>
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
