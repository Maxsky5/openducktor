import type { RuntimeDescriptor, RuntimeKind } from "@openducktor/contracts";
import type { RuntimeDriver, RuntimeDrivers } from "@openducktor/runtime-orchestration";
import { Effect } from "effect";
import type { ReadEnvironment } from "../../ports/user-environment-port";
import { buildProfileNonSecretLaunch } from "../../domain/runtimes/runtime-profile-launch-fields";
import type { HostError } from "../../effect/host-errors";
import type { RuntimeHealthPort } from "../../ports/runtime-health-port";
import type { RuntimeStarterPort } from "../../ports/runtime-registry-port";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import type { RuntimeSessionOperations } from "./runtime-session-operations";

export type CreateRuntimeDriversInput = {
  descriptorFor: (kind: RuntimeKind) => RuntimeDescriptor;
  starters: Readonly<Record<RuntimeKind, RuntimeStarterPort>>;
  sessionOperations: Readonly<Record<RuntimeKind, RuntimeSessionOperations>>;
  runtimeHealth: Pick<RuntimeHealthPort, "readVersion">;
  toolDiscovery: Pick<ToolDiscoveryPort, "validateToolPath">;
  readEnv?: ReadEnvironment;
};

/** Builds the runtime orchestration driver of each kind from its host adapters. */
export const createRuntimeDrivers = ({
  descriptorFor,
  starters,
  sessionOperations,
  runtimeHealth,
  toolDiscovery,
  readEnv = Effect.sync(() => process.env),
}: CreateRuntimeDriversInput): RuntimeDrivers<HostError> => {
  const driverFor = (kind: RuntimeKind): RuntimeDriver<HostError> => {
    const descriptor = descriptorFor(kind);
    const operations = sessionOperations[kind];
    return {
      descriptor,
      start: (context) =>
        starters[kind].startRuntime({ ...context, runtimeKind: kind, descriptor }),
      // The start already ran the runtime, so the version read must not start a second one.
      probeVersion: (profile) =>
        readEnv.pipe(
          Effect.flatMap((env) =>
            runtimeHealth.readVersion(profile.executablePath, {
              env: buildProfileNonSecretLaunch(env, profile).env,
            }),
          ),
        ),
      validateExecutable: (profile) =>
        toolDiscovery.validateToolPath(kind, profile.executablePath).pipe(Effect.asVoid),
      stopSession: (target, runtime) => operations.stopSession(target, runtime),
      probeSession: (target, runtime) => operations.probeSessionStatus(target, runtime),
    };
  };
  return {
    opencode: driverFor("opencode"),
    codex: driverFor("codex"),
    claude: driverFor("claude"),
    antigravity: driverFor("antigravity"),
  };
};
