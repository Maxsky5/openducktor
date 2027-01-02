import { createRuntimeAdmissionGate } from "@openducktor/runtime-orchestration";
import { Effect } from "effect";
import {
  createServerSettingsConfigReads,
  type RunnerLocalValues,
} from "../../../adapters/runner-link/runner-side/server-reads";
import { createAgentTextGenerationService } from "../../../application/runtimes/agent-text-generation-service";
import { createClaudeToolCatalogService } from "../../../application/runtimes/claude-tool-catalog-service";
import { createRuntimeAdmissionPort } from "../../../application/runtimes/host-runtime-ports";
import type { MachineSessionFoldersPort } from "../../../ports/session-folders-port";
import type { WorktreeGates } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import type { HostOperationErrorAggregate } from "../../../effect/host-errors";
import type { ServerLinkPort } from "../../../ports/server-request-port";
import { createRuntimeDefinitionsService } from "../../../application/runtimes/runtime-definitions-service";
import { createCheckoutPathResolver } from "../shared/node-checkout-path";
import type { NodeRunnerLiveDeps } from "../../../interface/runner-link/runner/live-operation-handlers";
import type { NodeRunnerLiveInputs } from "../../../adapters/runner-link/runner-side/server-live-inputs";
import type { NodeRunnerMcpRuntimeParts } from "./mcp-bridge-runner-services";
import { createRunnerLiveState } from "./runner-live-state";
import { createRunnerRuntimeComposition } from "./runner-runtime-composition";
import type { NodeRunnerInput } from "./node-runner-input";
import type { NodeRunnerRuntimeInputs } from "./runtime-settings-runner-services";

/** The parts of the runner core that its live sessions and runtimes use. */
type NodeRunnerLiveParts = {
  link: Pick<ServerLinkPort, "server" | "serverSupports" | "publishHostEvent">;
  inputs: NodeRunnerLiveInputs;
  worktreeGates: WorktreeGates;
  runtimeInputs: NodeRunnerRuntimeInputs;
  machine: RunnerLocalValues & {
    git: Parameters<typeof createRunnerRuntimeComposition>[0]["git"];
    worktreeBases: Parameters<typeof createRunnerRuntimeComposition>[0]["worktreeBases"];
    sessionFolders: MachineSessionFoldersPort;
  };
  /** The MCP host bridge of the runner, which the runtimes connect to the workflow tools. */
  mcpBridge: NodeRunnerMcpRuntimeParts;
  reportFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void>;
};

/** Builds the live sessions of a runner core. A test core can give its own live sessions. */
export type NodeRunnerLiveFactory = (parts: NodeRunnerLiveParts) => NodeRunnerLiveDeps;

/**
 * Builds the live sessions and the shared runtimes of the runner, with the runtime adapters, the
 * approval policy, the auto-resume, and the model work of the runtimes.
 */
export const createNodeRunnerLive =
  (runner: NodeRunnerInput): NodeRunnerLiveFactory =>
  ({ link, inputs, worktreeGates, runtimeInputs, machine, mcpBridge, reportFailure }) => {
    const definitions = createRuntimeDefinitionsService();
    const runtimeAdmissionGate = createRuntimeAdmissionGate();
    const runtimeAdmission = createRuntimeAdmissionPort(runtimeAdmissionGate);
    const liveState = createRunnerLiveState({
      readModelPreferences: runtimeInputs.readModelPreferences,
      inputs,
      runtimeAdmission,
      definitions,
      lifecycleLogger: runner.lifecycleLogger,
      onBackgroundFailure: reportFailure,
    });
    const runtimes = createRunnerRuntimeComposition({
      runner,
      liveState: liveState.live,
      onBackgroundFailure: reportFailure,
      mcpBridge,
      resolveWorkflowRolePolicy: inputs.resolveWorkflowRolePolicy,
      runtimeAdmissionGate,
      runtimeInputs,
      worktreeBases: machine.worktreeBases,
      sessionFolders: machine.sessionFolders,
      git: machine.git,
      readWorkspaceCatalogSnapshot: createServerSettingsConfigReads(link.server, machine)
        .readWorkspaceCatalogSnapshot,
      publishHostEvent: link.publishHostEvent,
      worktreeGates,
    });
    const adapterRegistry = liveState.liveSessionAdapterRegistry;
    return {
      live: liveState.live,
      adapterRegistry,
      runtimeAdmission,
      resolveSessionProfileId: liveState.resolveSessionProfileId,
      approval: liveState.approval,
      autoResume: liveState.autoResume,
      composerPredictions: liveState.composerPredictions,
      queryAdapters: liveState.queryAdapters,
      stopRuntimes: () => runtimes.registry.stopAllRuntimes().pipe(Effect.asVoid),
      runtimeRegistry: runtimes.registry,
      runtimeHost: {
        runtime: runtimes.runtime,
        settingsChanges: runtimes.settingsChanges,
        textGeneration: createAgentTextGenerationService({
          readModelPreferences: runtimeInputs.readModelPreferences,
          runtimeRegistry: runtimes.registry,
          adapterRegistry,
        }),
        claudeToolCatalog: createClaudeToolCatalogService({
          runtimeRegistry: runtimes.registry,
          adapterRegistry,
        }),
        checkoutPath: createCheckoutPathResolver(runtimeInputs.repoConfigs),
      },
    };
  };
