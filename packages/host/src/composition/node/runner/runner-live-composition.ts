import { createRuntimeAdmissionGate } from "@openducktor/runtime-orchestration";
import { resolveRuntimeProfileId } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  createServerSettingsConfigReads,
  type RunnerLocalValues,
} from "../../../adapters/runner-link/runner-side/server-reads";
import { createAgentTextGenerationService } from "../../../application/runtimes/agent-text-generation-service";
import { createClaudeToolCatalogService } from "../../../application/runtimes/claude-tool-catalog-service";
import { createRuntimeAdmissionPort } from "../../../application/runtimes/host-runtime-ports";
import type { WorktreeGates } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import type { HostOperationErrorAggregate } from "../../../effect/host-errors";
import type { MachinePathsPort } from "../../../ports/machine-paths-port";
import type { ServerLinkPort } from "../../../ports/server-request-port";
import { createHostRuntimeDefinitionsService } from "../shared/create-host-runtime-definitions-service";
import { createCheckoutPathResolver } from "../shared/node-checkout-path";
import { createRuntimeStartWait } from "../shared/user-path-guards";
import type { NodeRunnerLiveDeps } from "../../../interface/runner-link/runner/live-operation-handlers";
import type { NodeRunnerLiveInputs } from "../../../adapters/runner-link/runner-side/server-live-inputs";
import type { NodeRunnerMcpRuntimeParts } from "./mcp-bridge-runner-services";
import { readModelPreferences } from "../../../application/runtimes/runtime-model-selection";
import { createRunnerLiveState } from "./runner-live-state";
import { createRunnerRuntimeComposition } from "./runner-runtime-composition";
import type { NodeRunnerInput } from "./node-runner-input";
import { createStopRuntimesStep } from "../../host-lifecycle";
import type { NodeRunnerRuntimeInputs } from "./runtime-settings-runner-services";

/** The parts of the runner core that its live sessions and runtimes use. */
type NodeRunnerLiveParts = {
  link: Pick<ServerLinkPort, "server" | "publishHostEvent">;
  inputs: NodeRunnerLiveInputs;
  worktreeGates: WorktreeGates;
  runtimeInputs: NodeRunnerRuntimeInputs;
  machine: RunnerLocalValues & {
    git: Parameters<typeof createRunnerRuntimeComposition>[0]["git"];
    paths: MachinePathsPort;
    worktreeBases: Parameters<typeof createRunnerRuntimeComposition>[0]["worktreeBases"];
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
    const definitions = createHostRuntimeDefinitionsService();
    const runtimeAdmissionGate = createRuntimeAdmissionGate();
    const waitForRuntimeStart = createRuntimeStartWait(
      runner.environment.userEnvironment,
      (runtimeProfileId) => runtimes.awaitFirstStart(runtimeProfileId),
    );
    const runtimeAdmission = createRuntimeAdmissionPort(runtimeAdmissionGate);
    const liveState = createRunnerLiveState({
      readModelPreferences: readModelPreferences(runtimeInputs.runtimeProfiles),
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
      runtimeDefinitionsService: definitions,
      runtimeInputs,
      worktreeBases: machine.worktreeBases,
      git: machine.git,
      readWorkspaceCatalogSnapshot: createServerSettingsConfigReads(link.server, machine)
        .readWorkspaceCatalogSnapshot,
      publishHostEvent: link.publishHostEvent,
      worktreeGates,
    });
    const runtimeRegistry = runtimes.registry;
    const adapterRegistry = liveState.liveSessionAdapterRegistry;
    const textGeneration = createAgentTextGenerationService({
      readModelPreferences: readModelPreferences(runtimeInputs.runtimeProfiles),
      runtimeRegistry,
      adapterRegistry,
    });
    return {
      live: liveState.live,
      adapterRegistry,
      runtimeAdmission,
      resolveSessionProfileId: liveState.resolveSessionProfileId,
      approval: liveState.approval,
      autoResume: liveState.autoResume,
      composerPredictions: liveState.composerPredictions,
      queryAdapters: liveState.queryAdapters,
      stopRuntimes: () => createStopRuntimesStep(runtimeRegistry, runner.lifecycleLogger).run(),
      runtimeRegistry,
      waitForRuntimeStart,
      runtimeHost: {
        runtime: runtimes.runtime,
        settingsChanges: runtimes.settingsChanges,
        textGeneration: {
          ...textGeneration,
          // A user waits for this text. The names of `generateJson` have a fallback, and a start
          // asks for them while it holds the task gate, so they do not wait.
          generate: (input) =>
            Effect.andThen(
              waitForRuntimeStart(
                resolveRuntimeProfileId(input.model.runtimeKind, input.model.runtimeProfileId),
              ),
              textGeneration.generate(input),
            ),
        },
        claudeToolCatalog: createClaudeToolCatalogService({
          runtimeRegistry,
          adapterRegistry,
        }),
        checkoutPath: createCheckoutPathResolver(runtimeInputs.repoConfigs),
      },
    };
  };
