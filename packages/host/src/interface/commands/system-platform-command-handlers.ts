import { APP_PLATFORM_VALUES, appPlatformSchema } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";

type PlatformSource = () => string;

const supportedPlatformsText =
  APP_PLATFORM_VALUES.length > 1
    ? `${APP_PLATFORM_VALUES.slice(0, -1).join(", ")}, and ${APP_PLATFORM_VALUES.at(-1)}`
    : (APP_PLATFORM_VALUES[0] ?? "");

export const createSystemPlatformCommandHandlers = (
  platformSource: PlatformSource = () => process.platform,
) =>
  ({
    // The runner reads the input of the command before its handler runs.
    system_get_platform: () =>
      Effect.gen(function* () {
        const platform = platformSource();
        const parsed = appPlatformSchema.safeParse(platform);

        if (!parsed.success) {
          return yield* Effect.fail(
            new HostValidationError({
              message: `Unsupported OpenDucktor app platform: ${platform}. Supported platforms are ${supportedPlatformsText}.`,
              field: "platform",
              details: { platform, supportedPlatforms: APP_PLATFORM_VALUES },
            }),
          );
        }

        return parsed.data;
      }),
  }) satisfies HostCommandHandlerDefinitions;
