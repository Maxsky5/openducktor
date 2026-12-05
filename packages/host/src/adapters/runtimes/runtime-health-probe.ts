import type { RuntimeHealth, RuntimeKind } from "@openducktor/contracts";
import { Effect } from "effect";
import { errorMessage } from "../../effect/host-errors";
import type {
  RuntimeExecutableProbeLaunch,
  RuntimeExecutableProbesByKind,
} from "../../ports/runtime-executable-probe-port";
import type { RuntimeHealthPort } from "../../ports/runtime-health-port";
import type { SystemCommandPort } from "../../ports/system-command-port";
import { type ToolDiscoveryPort, validateExactToolPath } from "../../ports/tool-discovery-port";

// The shared version command keeps the output plain. This timeout limits a slow version read.
const VERSION_TIMEOUT_MS = 2_000;

const toStringEnvRecord = (
  env: NodeJS.ProcessEnv | undefined,
): Record<string, string> | undefined => {
  if (!env) return undefined;
  const record: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      record[key] = value;
    }
  }
  return record;
};

const runtimeHealth = (
  kind: RuntimeKind,
  executablePath: string,
  version: string | null,
  error: string | null,
): RuntimeHealth => ({
  kind,
  enabled: true,
  ok: error === null,
  executablePath,
  version,
  error,
});

export const createRuntimeHealthProbe = (
  systemCommands: SystemCommandPort,
  toolDiscovery: ToolDiscoveryPort,
  executableProbes: RuntimeExecutableProbesByKind,
): RuntimeHealthPort => {
  // A failed version read only leaves the version unknown. The protocol probe or the runtime
  // start reports whether the executable works.
  const readVersion: RuntimeHealthPort["readVersion"] = (executablePath, options) => {
    const env = toStringEnvRecord(options?.env);
    return systemCommands
      .versionCommand(
        executablePath,
        ["--version"],
        env ? { timeoutMs: VERSION_TIMEOUT_MS, env } : { timeoutMs: VERSION_TIMEOUT_MS },
      )
      .pipe(Effect.orElseSucceed(() => null));
  };
  return {
    readVersion,
    getRuntimeHealth(
      kind: RuntimeKind,
      executablePath: string,
      launch?: RuntimeExecutableProbeLaunch,
    ) {
      return Effect.gen(function* () {
        const validatedPath = yield* Effect.result(
          validateExactToolPath(toolDiscovery, kind, executablePath),
        );
        if (validatedPath._tag === "Failure") {
          return runtimeHealth(kind, executablePath, null, errorMessage(validatedPath.failure));
        }
        const binary = validatedPath.success.path;
        const [probeResult, version] = yield* Effect.all(
          [
            Effect.result(executableProbes[kind].probeExecutable(binary, launch)),
            readVersion(binary, launch?.env ? { env: launch.env } : undefined),
          ] as const,
          { concurrency: 2 },
        );
        // Probe failures carry their own guidance. Keep the installed version beside each one.
        return runtimeHealth(
          kind,
          binary,
          version,
          probeResult._tag === "Failure" ? probeResult.failure.message : null,
        );
      });
    },
  };
};
