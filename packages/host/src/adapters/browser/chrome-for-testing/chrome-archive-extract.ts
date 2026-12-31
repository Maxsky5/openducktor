import path from "node:path";
import { Effect } from "effect";
import type { SystemCommandPort } from "../../../ports/system-command-port";
import {
  type ChromeArchiveExtractor,
  ChromeForTestingInstallError,
} from "./chrome-for-testing-installer";

const EXTRACT_TIMEOUT_MS = 10 * 60_000;

export const resolveSystemArchiveExtractor = (input: {
  readonly systemCommands: SystemCommandPort;
  readonly platform: NodeJS.Platform;
  readonly systemRoot: string | undefined;
  readonly setupAdvice: string;
}): Effect.Effect<ChromeArchiveExtractor, ChromeForTestingInstallError> =>
  Effect.gen(function* () {
    const windows = input.platform === "win32";
    const name = windows ? "tar.exe" : "unzip";
    // Use the Windows tool that supports ZIP files even if another tar is on PATH.
    const command = windows
      ? path.win32.join(input.systemRoot ?? "C:\\Windows", "System32", name)
      : name;
    const resolved = yield* input.systemCommands.resolveCommandPath(command).pipe(
      Effect.mapError(
        (cause) =>
          new ChromeForTestingInstallError({
            message: `Could not find ${name} to extract Chrome for Testing: ${cause.message}`,
            cause,
          }),
      ),
    );
    if (resolved === null) {
      const advice = windows
        ? "Windows 10 and later include tar.exe. Update Windows, then retry."
        : input.platform === "linux"
          ? `On Debian or Ubuntu, setup can install unzip. ${input.setupAdvice}`
          : "Install unzip, then retry.";
      return yield* new ChromeForTestingInstallError({
        message: `OpenDucktor cannot find ${name} to extract Chrome for Testing. ${advice}`,
      });
    }
    return (archivePath: string, destination: string) =>
      Effect.gen(function* () {
        const args = windows
          ? ["-xf", archivePath, "-C", destination]
          : ["-q", "-o", archivePath, "-d", destination];
        const result = yield* input.systemCommands
          .runCommandAllowFailure(resolved, args, { timeoutMs: EXTRACT_TIMEOUT_MS })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ChromeForTestingInstallError({
                  message: `${name} could not extract Chrome for Testing: ${cause.message}`,
                  cause,
                }),
            ),
          );
        if (!result.ok) {
          return yield* new ChromeForTestingInstallError({
            message: `${name} could not extract Chrome for Testing (exit code ${result.exitCode ?? "unknown"}): ${result.stderr.trim() || "no error output"}`,
          });
        }
      });
  });
