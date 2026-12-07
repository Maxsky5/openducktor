import type { RuntimeKind, RuntimeProfileId, RuntimeProfileSettings } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { RuntimeProfileLaunchSettings } from "../domain/runtimes/runtime-profile-launch-fields";
import type { HostError, HostOperationErrorAggregate } from "../effect/host-errors";

export type DirectoryCheck = (
  directoryPath: string,
) => Effect.Effect<{ exists: boolean; isDirectory: boolean }, HostOperationErrorAggregate>;

export type RuntimeProfileLaunchResolver = {
  resolveLaunchSettings(
    profile: RuntimeProfileSettings,
    options: { readonly includeSecrets: boolean },
  ): Effect.Effect<RuntimeProfileLaunchSettings, HostOperationErrorAggregate>;
  resolveLaunchSettingsById(
    profileId: RuntimeProfileId,
    options: { readonly includeSecrets: boolean; readonly expectedKind?: RuntimeKind | undefined },
  ): Effect.Effect<RuntimeProfileLaunchSettings, HostError>;
};
