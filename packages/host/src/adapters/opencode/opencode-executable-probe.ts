import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { Effect } from "effect";
import type { RuntimeExecutableProbePort } from "../../ports/runtime-executable-probe-port";
import { useRuntimeProbeResource } from "../runtimes/runtime-executable-probe-lifecycle";
import {
  acquireOpenCodeStandalone,
  type OpenCodeStandaloneOptions,
} from "./opencode-standalone-process";

export type CreateOpenCodeExecutableProbeInput = OpenCodeStandaloneOptions;
export const createOpenCodeExecutableProbe = (
  options: CreateOpenCodeExecutableProbeInput = {},
): RuntimeExecutableProbePort => ({
  probeExecutable(executablePath, launch) {
    const standaloneInput: Parameters<typeof acquireOpenCodeStandalone>[0] = {
      ...options,
      executablePath,
      workingDirectory: homedir(),
      runtimeId: randomUUID(),
    };
    if (launch?.env) {
      const launchEnv = launch.env;
      standaloneInput.readEnv = () => launchEnv;
    }
    if (launch?.arguments) {
      standaloneInput.arguments = launch.arguments;
    }
    return useRuntimeProbeResource({
      acquire: acquireOpenCodeStandalone(standaloneInput),
      probe: (owned) => owned.waitReady.pipe(Effect.asVoid),
      release: (owned) => owned.stop,
      cleanupOperation: "opencodeExecutableProbe.cleanup",
    });
  },
});
