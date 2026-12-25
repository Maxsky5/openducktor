import type { NodeRunnerLiveDeps } from "../composition/node/runner/create-node-runner-core";
import { Effect } from "effect";
import { unexpectedEffectCall } from "./service-test-doubles";

const unserved = (name: string) => unexpectedEffectCall("runner", name);

/**
 * The live deps of a test runner with its live state and profile lookup. The approval policy, the
 * auto-resume, the runtimes, and the runtime adapters of the runner die with their name unless
 * `overrides` gives them. The list of runtime adapters is empty.
 */
export const testRunnerLiveDeps = (
  deps: Pick<NodeRunnerLiveDeps, "live" | "resolveSessionProfileId"> & Partial<NodeRunnerLiveDeps>,
): NodeRunnerLiveDeps => ({
  approval: { reply: unserved("approval.reply"), shutdown: unserved("approval shutdown") },
  autoResume: {
    initialize: unserved("auto-resume start"),
    hasScheduled: () => {
      throw new Error("Unexpected auto-resume check");
    },
    setEnabled: unserved("autoResume.setEnabled"),
    cancel: unserved("autoResume.cancel"),
    dispose: unserved("autoResume dispose"),
  },
  composerPredictions: {
    initialize: unserved("composer predictions start"),
    setEnabled: unserved("composerPredictions.setEnabled"),
    dispose: unserved("composer predictions dispose"),
  },
  runtimeRegistry: {
    status: unserved("runtime.status"),
    requireReady: unserved("runtime.requireReady"),
    probeSessionStatus: unserved("runtime.probeSessionStatus"),
    stopSession: unserved("runtime.stopSession"),
  },
  waitForRuntimeStart: () => Effect.void,
  queryAdapters: {
    resolveForScope: unserved("runtimeQuery.resolveAdapter"),
    findOwnerProfileId: unserved("runtimeQuery.findOwnerProfileId"),
  },
  stopRuntimes: unserved("runtime shutdown"),
  adapterRegistry: {
    register: unserved("adapter register"),
    remove: unserved("adapter remove"),
    list: () => [],
    resolveForScope: unserved("adapter resolveForScope"),
    resolveControlForScope: unserved("adapter resolveControlForScope"),
  },
  runtimeAdmission: {
    admit: unserved("runtimeAdmission.admit"),
    admitWithCancel: unserved("runtimeAdmission.admitWithCancel"),
  },
  runtimeHost: {
    runtime: {
      initialize: unserved("runtime initialize"),
      snapshot: unserved("runtimeHost.snapshot"),
      requireRuntime: unserved("runtime_require"),
      restartImpact: unserved("runtime_restart_impact"),
      restart: unserved("runtime_restart"),
    },
    settingsChanges: {
      preview: unserved("runtimeHost.previewSettingsChange"),
      withChange: unserved("runtimeHost.holdSettingsChange"),
    },
    textGeneration: {
      generate: unserved("textGeneration.generate"),
      generateJson: unserved("textGeneration.generateJson"),
    },
    claudeToolCatalog: { load: unserved("agent_runtime_claude_tool_catalog") },
    checkoutPath: unserved("checkout path"),
  },
  ...deps,
});
