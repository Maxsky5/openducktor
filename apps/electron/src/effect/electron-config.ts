import { readFileSync } from "node:fs";
import { Effect } from "effect";
import { z } from "zod";
import {
  ElectronValidationError,
  type ElectronValidationErrorAggregate,
  errorMessage,
} from "./electron-errors.ts";

const DEFAULT_RENDERER_DEV_PORT = 0;
const packageVersionSchema = z.object({ version: z.string().trim().min(1) });

export const resolveRendererDevPortEffect = (
  rawPort: string | undefined,
  operation = "electron.config.resolve-renderer-dev-port",
): Effect.Effect<number, ElectronValidationErrorAggregate> => {
  const trimmedPort = rawPort?.trim();
  if (!trimmedPort) {
    return Effect.succeed(DEFAULT_RENDERER_DEV_PORT);
  }

  const port = Number(trimmedPort);
  if (!/^\d+$/.test(trimmedPort) || port > 65_535) {
    return Effect.fail(
      new ElectronValidationError({
        operation,
        message: `ELECTRON_RENDERER_DEV_PORT must be an integer between 0 and 65535: ${rawPort}`,
        field: "ELECTRON_RENDERER_DEV_PORT",
        details: { rawPort },
      }),
    );
  }

  return Effect.succeed(port);
};

export const readPackageVersionEffect = (
  packageJsonPath: string,
): Effect.Effect<string, ElectronValidationErrorAggregate> =>
  Effect.gen(function* () {
    const packageJson = yield* Effect.try({
      try: () => JSON.parse(readFileSync(packageJsonPath, "utf-8")),
      catch: (cause) =>
        new ElectronValidationError({
          operation: "electron.config.read-package-version",
          message: errorMessage(cause),
          path: packageJsonPath,
          cause,
        }),
    });
    const parsed = packageVersionSchema.safeParse(packageJson);
    if (!parsed.success) {
      return yield* Effect.fail(
        new ElectronValidationError({
          operation: "electron.config.read-package-version",
          message: `Missing package version in ${packageJsonPath}`,
          path: packageJsonPath,
          details: { packageJsonPath },
        }),
      );
    }
    return parsed.data.version;
  });
