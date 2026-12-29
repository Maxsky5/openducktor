import {
  hostCommandFailure,
  hostInvokeFailureFromError,
  HostOperationError,
  type HostCommandResult,
  type EffectHostCommandDispatch,
  type HostCommandHandlerError,
  type EffectNodeHostCommandRouter,
} from "@openducktor/host";
import { Effect } from "effect";
import {
  type HostCommandInputRecord,
  settingsSnapshotSchema,
  themePreferenceSchema,
} from "@openducktor/contracts";
import { errorMessage } from "../effect/electron-errors";
import type { createElectronMainRuntimeBindings } from "./electron-main-runtime-bindings";
import { type NativeThemeSource, nativeThemeSource } from "./native-theme-source";

import { runElectronEffect } from "../effect/electron-boundary";
import type { HostChannelReply } from "@openducktor/remote-host/host-channel";

/** Local IPC and remote clients must apply the same native effects after successful host commands. */
export const createElectronHostDispatch =
  (
    router: Pick<EffectNodeHostCommandRouter, "dispatch">,
    bindings: Pick<ReturnType<typeof createElectronMainRuntimeBindings>, "runHostCommand">,
    nativeTheme: { themeSource: NativeThemeSource },
  ): EffectHostCommandDispatch =>
  (command: string, args?: HostCommandInputRecord) =>
    Effect.suspend(() => {
      let hostFailure: HostCommandHandlerError | undefined;
      const operation = router.dispatch(command, args).pipe(
        Effect.tap((value) =>
          Effect.sync(() => {
            if (command === "workspace_get_settings_snapshot")
              nativeTheme.themeSource = nativeThemeSource(
                settingsSnapshotSchema.parse(value).theme,
              );
            else if (command === "get_theme")
              nativeTheme.themeSource = nativeThemeSource(themePreferenceSchema.parse(value));
            else if (command === "set_theme")
              nativeTheme.themeSource = nativeThemeSource(
                themePreferenceSchema.unwrap().parse(args?.theme),
              );
          }),
        ),
        Effect.tapError((error) =>
          Effect.sync(() => {
            hostFailure = error;
          }),
        ),
      );
      return Effect.tryPromise({
        // An interrupted read aborts the signal, so the command stops and runs its cleanup.
        try: (signal) => bindings.runHostCommand(command, operation, signal),
        catch: (cause) => {
          if (hostFailure !== undefined && cause === hostFailure) return hostFailure;
          return new HostOperationError({
            operation: "electron.host.invoke",
            message: errorMessage(cause),
            cause,
            details: { hostInvokeFailure: hostInvokeFailureFromError(hostFailure) },
          });
        },
      });
    });

/** Runs a command of a desktop window and returns its result or its host error payload. */
export const runElectronHostChannelInvoke = async <E extends Error>(
  effect: Effect.Effect<HostCommandResult, E>,
  signal?: AbortSignal,
): Promise<HostChannelReply> => {
  try {
    return { result: await runElectronEffect(effect, signal) };
  } catch (cause) {
    return hostCommandFailure(cause);
  }
};
