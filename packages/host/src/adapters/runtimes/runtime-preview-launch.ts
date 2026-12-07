import {
  defaultRuntimeProfileId,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  checkRuntimeProfileKindMatch,
  formatRuntimeProfileLabel,
} from "../../domain/runtimes/runtime-profile-launch-fields";
import type { RuntimeProfileLaunchResolver } from "../../ports/runtime-profile-launch-port";
import { type ToolDiscoveryPort, validateExactToolPath } from "../../ports/tool-discovery-port";

/** Resolves profile launch settings and validated executable path for a model-catalog preview. */
export const resolveRuntimePreviewLaunch = ({
  kind,
  runtimeProfileId,
  runtimeProfileService,
  toolDiscovery,
}: {
  kind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
  runtimeProfileService: Pick<RuntimeProfileLaunchResolver, "resolveLaunchSettingsById">;
  toolDiscovery: ToolDiscoveryPort;
}) =>
  Effect.gen(function* () {
    const launch = yield* runtimeProfileService.resolveLaunchSettingsById(
      runtimeProfileId ?? defaultRuntimeProfileId(kind),
      { includeSecrets: true, expectedKind: kind },
    );
    const kindMismatch = checkRuntimeProfileKindMatch(launch.profile, kind);
    if (kindMismatch) {
      return yield* kindMismatch;
    }
    const { path: executablePath } = yield* validateExactToolPath(
      toolDiscovery,
      kind,
      launch.profile.executablePath,
    );
    return {
      launch,
      executablePath,
      env: launch.env,
      arguments: launch.arguments,
      loginFolder: launch.loginFolder,
      profileLabel: formatRuntimeProfileLabel(launch.profile),
      redact: launch.redact,
    };
  });
