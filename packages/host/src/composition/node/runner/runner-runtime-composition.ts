import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";
import { homedir } from "node:os";
import {
  defaultRuntimeProfileId,
  resolveCodexEffectivePolicy,
  type RuntimeKind,
} from "@openducktor/contracts";
import { requireCodexPolicy } from "../../../application/runtimes/codex-session-policy";
import type { WorkflowRolePolicyResolver } from "@openducktor/core";
import {
  createRuntimeOrchestrator,
  describeRuntimeStatusChange,
  type RuntimeAdmissionGate,
  type RuntimeObserver,
} from "@openducktor/runtime-orchestration";
import { Effect } from "effect";
import { createCodexLiveSessionAdapterPreparer } from "../../../adapters/agent-sessions/codex-live-session-adapter";
import { createCodexRuntimeStarter } from "../../../adapters/codex/codex-runtime-starter";
import { createCodexDirectoryMatcher } from "../../../adapters/codex/codex-directory-identity";
import { createOpenDucktorMcpServerConfigResolver } from "../../../adapters/mcp/openducktor-mcp-server-config";
import { createRuntimeDrivers } from "../../../adapters/runtimes/runtime-drivers";
import { createRuntimeSessionOperations } from "../../../adapters/runtimes/runtime-session-operations";
import type { AgentSessionLiveStateService } from "../../../application/agent-sessions/agent-session-live-state-service";
import { createClaudeLaunchPolicy } from "../../../application/runtimes/claude-launch-policy";
import {
  createLiveSessionInventory,
  createRuntimeRegistryPort,
  createRuntimeSettingsSource,
} from "../../../application/runtimes/host-runtime-ports";
import {
  createRunnerRuntimeService,
  createRuntimeSettingsChanges,
} from "../../../application/runtimes/host-runtime-service";
import type { RuntimeDefinitionsService } from "../../../application/runtimes/runtime-definitions-service";
import { formatRuntimeProfileLabel } from "../../../domain/runtimes/runtime-profile-launch-fields";
import type { WorktreeGates } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import {
  toHostOperationError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";
import type { NodeRunnerRuntimeInputs } from "./runtime-settings-runner-services";
import type { NodeRunnerMcpRuntimeParts } from "./mcp-bridge-runner-services";
import type { RuntimeStarterPort } from "../../../ports/runtime-registry-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import { writeHostLifecycleLog } from "../../host-lifecycle";
import type { HostEventEnvelope } from "@openducktor/contracts";
import type { RuntimeWorkingDirectoryDependencies } from "../../../application/runtimes/runtime-working-directory";
import { resolveClaudeMcpBridgeConnection } from "./claude-mcp-bridge-connection";
import { createAntigravityRuntimeComposition } from "./antigravity-runtime-composition";
import { createClaudeRuntimeComposition } from "./claude-runtime-composition";
import type { NodeRunnerInput } from "./node-runner-input";
import { createOpenCodeRuntimeComposition } from "./opencode-runtime-composition";
import { createRuntimeStatusPublisher } from "../shared/runtime-lifecycle-publisher";
import { guardRuntimeStart } from "../shared/user-path-guards";

/** Composes the shared runtime of each kind of the runner, its registry, and its lifecycle. */
export const createRunnerRuntimeComposition = ({
  runner,
  liveState,
  onBackgroundFailure,
  mcpBridge,
  resolveWorkflowRolePolicy,
  runtimeAdmissionGate,
  runtimeDefinitionsService,
  runtimeInputs,
  worktreeBases,
  git,
  readWorkspaceCatalogSnapshot,
  publishHostEvent,
  worktreeGates,
}: {
  /** The environment, the machine ports, and the runtime inputs of the runner. */
  runner: NodeRunnerInput;
  liveState: AgentSessionLiveStateService;
  onBackgroundFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void, never>;
  /** The MCP host bridge of the runner, which the runtimes connect to the workflow tools. */
  mcpBridge: NodeRunnerMcpRuntimeParts;
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  runtimeAdmissionGate: RuntimeAdmissionGate;
  runtimeDefinitionsService: RuntimeDefinitionsService;
  /** The runtime profiles and the server reads of the runtimes of the runner. */
  runtimeInputs: NodeRunnerRuntimeInputs;
  worktreeBases: WorktreeBasesPort;
  git: RuntimeWorkingDirectoryDependencies["gitPort"];
  /** The workspace catalog of the server, for the runtimes that each workspace needs. */
  readWorkspaceCatalogSnapshot: SettingsConfigPort["readWorkspaceCatalogSnapshot"];
  publishHostEvent: (envelope: HostEventEnvelope) => void;
  /** The worktree gates of the runner. A native read of a worktree holds its read gate. */
  worktreeGates: Pick<WorktreeGates, "runWorktreeRead">;
}) => {
  const { hostInstanceId, clientVersion, lifecycleLogger, environment, machine } = runner;
  const configuredRuntimeStarter = runner.runtimeStarter;
  const resolveBridge = () => mcpBridge;
  const workingDirectoryDependencies = {
    gitPort: git,
    filesystem: machine.filesystem,
    worktreeBases,
    workspaceSettingsService: runtimeInputs.repoConfigs,
  };
  const {
    codexAppServer,
    codexTransportRegistry,
    runtimeExecutableProbes,
    runtimeHealth,
    toolDiscovery,
  } = machine;
  const { runtimeDistribution, userEnvironment, readEnv, startupEnv } = environment;
  const { runtimeProfiles: runtimeProfileService, agentRuntimes } = runtimeInputs;
  const directoriesMatch = createCodexDirectoryMatcher(machine.filesystem);
  const mcpServerConfigFor = (runtimeKind: RuntimeKind) =>
    createOpenDucktorMcpServerConfigResolver({
      resolveBridge,
      runtimeDistribution,
      runtimeKind,
      toolDiscovery,
    });
  // Shared runtimes start in the user home directory. Each operation names its own directory.
  const launchDirectory = homedir();
  const claudeRuntime = createClaudeRuntimeComposition({
    launchPolicy: createClaudeLaunchPolicy(agentRuntimes),
    liveSessionLifecycle: liveState,
    onBackgroundFailure,
    readRuntimeVersion: (profileId) =>
      Effect.runSync(orchestrator.status(profileId ?? defaultRuntimeProfileId("claude")))
        ?.version ?? null,
    runtimeExecutableProbe: runtimeExecutableProbes.claude,
    runtimeDistribution,
    runtimeProfileService,
    toolDiscovery,
    workingDirectoryDependencies,
    resolveMcpBridgeConnection: (workspaceId) =>
      resolveClaudeMcpBridgeConnection(resolveBridge(), workspaceId),
    resolveWorkflowRolePolicy,
    composerPredictionsEnabled: liveState.composerPredictions.enabled,
  });
  const codexStarterInput: Parameters<typeof createCodexRuntimeStarter>[0] = {
    toolDiscovery,
    codexAppServer: codexTransportRegistry,
    launchDirectory,
    liveSessionLifecycle: liveState,
    prepareLiveSessionAdapter: createCodexLiveSessionAdapterPreparer({
      directoriesMatch,
      // The preparer runs only after the orchestrator exists, at runtime start.
      readRuntimeVersion: (profileId) =>
        Effect.runSync(orchestrator.status(profileId ?? defaultRuntimeProfileId("codex")))
          ?.version ?? null,
      readEnv,
      prepareImageGenerations: runner.imageWorkers.prepareHistory,
      liveSessionLifecycle: liveState,
      codexAppServer,
      onBackgroundFailure,
      resolveMcpServerConfig: mcpServerConfigFor("codex"),
      resolveRuntimePolicy: ({ sessionScope, externalSessionId }) =>
        agentRuntimes.readAgentRuntimes().pipe(
          Effect.flatMap(({ codex }) =>
            Effect.try({
              try: () =>
                sessionScope.kind === "workflow"
                  ? resolveCodexEffectivePolicy(
                      codex,
                      sessionScope.role,
                      !resolveWorkflowRolePolicy({ ...sessionScope, externalSessionId }).readOnly,
                    )
                  : resolveCodexEffectivePolicy(codex, null, false),
              catch: (cause) => toHostOperationError(cause, "codex.resolve-runtime-policy"),
            }).pipe(Effect.flatMap(requireCodexPolicy)),
          ),
        ),
      resolveWorkflowRolePolicy,
    }),
    runtimeProfileService,
  };
  if (clientVersion) codexStarterInput.clientVersion = clientVersion;
  const { designerApprovals, workflowsReadiness } = mcpBridge;
  const opencodeRuntime = createOpenCodeRuntimeComposition({
    agentRuntimes,
    designerApprovals,
    launchDirectory,
    liveSessionLifecycle: liveState,
    readEnv,
    startupEnv,
    resolveMcpServerConfig: mcpServerConfigFor("opencode"),
    resolveWorkflowRolePolicy,
    runtimeProfileService,
    filesystem: machine.filesystem,
    taskSessionLifecycleCoordinator: worktreeGates,
    toolDiscovery,
  });
  const antigravityRuntime = createAntigravityRuntimeComposition({
    workflowsReadiness,
    attachmentStageDirectory: machine.localAttachments.stageDirectory(),
    clientVersion,
    composerPredictionsEnabled: liveState.composerPredictions.enabled,
    directoriesMatch,
    launchDirectory,
    liveSessionLifecycle: liveState,
    readEnv,
    readRuntimeSettings: () =>
      agentRuntimes.readAgentRuntimes().pipe(Effect.map(({ antigravity }) => antigravity)),
    resolveMcpServerConfig: mcpServerConfigFor("antigravity"),
    resolveWorkflowRolePolicy,
    runtimeProfileService,
    toolDiscovery,
  });
  const runtimeStarters = {
    antigravity: antigravityRuntime.runtimeStarter,
    claude: claudeRuntime.runtimeStarter,
    codex: createCodexRuntimeStarter(codexStarterInput),
    opencode: opencodeRuntime.runtimeStarter,
  } satisfies Record<RuntimeKind, RuntimeStarterPort>;
  const descriptorFor = (kind: RuntimeKind) => {
    const descriptor = runtimeDefinitionsService
      .listRuntimeDefinitions()
      .find((definition) => definition.kind === kind);
    if (!descriptor) throw new Error(`Runtime definition for ${kind} is missing.`);
    return descriptor;
  };
  const publishRuntimeStatus = createRuntimeStatusPublisher(
    { publish: publishHostEvent },
    hostInstanceId,
  );
  const writeLog = (level: "info" | "error", message: string) =>
    Effect.runFork(
      writeHostLifecycleLog(lifecycleLogger, level, message).pipe(
        Effect.catch(onBackgroundFailure),
      ),
    );
  // Every runtime state change reaches the host log, even when no frontend is connected.
  const observer: RuntimeObserver = {
    statusChanged: (change) => {
      publishRuntimeStatus(
        {
          id: change.runtimeProfileId,
          runtimeKind: change.runtimeKind,
          name: change.profileName,
          removed: change.removed,
          revision: change.revision,
          status: change.status,
        },
        change.status,
      );
      if (!change.status) return;
      const profileLabel = formatRuntimeProfileLabel({
        runtimeKind: change.runtimeKind,
        name: change.profileName,
      });
      const log = describeRuntimeStatusChange(change.previousState, change.status, profileLabel);
      if (log) writeLog(log.level, log.message);
    },
    backgroundFailure: (message) => writeLog("error", message),
  };
  const startGuard = guardRuntimeStart(
    configuredRuntimeStarter ?? {
      startRuntime: (runtimeInput) =>
        runtimeStarters[runtimeInput.runtimeKind].startRuntime(runtimeInput),
    },
    userEnvironment,
  );
  const orchestrator = createRuntimeOrchestrator({
    drivers: createRuntimeDrivers({
      descriptorFor,
      starters: {
        opencode: startGuard,
        codex: startGuard,
        claude: startGuard,
        antigravity: startGuard,
      },
      sessionOperations: createRuntimeSessionOperations({
        directoriesMatch,
        opencode: opencodeRuntime.sessionOperations,
        codexAppServer,
        claudeAgentSdk: claudeRuntime.sessionOperations,
        antigravity: antigravityRuntime.sessionOperations,
      }),
      runtimeHealth,
      toolDiscovery,
      readEnv,
    }),
    settings: createRuntimeSettingsSource({ readWorkspaceCatalogSnapshot }, runtimeProfileService),
    liveSessions: createLiveSessionInventory(liveState),
    observer,
    admission: runtimeAdmissionGate,
  });
  return {
    runtime: createRunnerRuntimeService({ hostInstanceId, orchestrator, runtimeProfileService }),
    settingsChanges: createRuntimeSettingsChanges(orchestrator),
    registry: createRuntimeRegistryPort(orchestrator),
    awaitFirstStart: orchestrator.awaitFirstStart,
  };
};
