import path from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import {
  errorMessage,
  runWebBoundary,
  WebDependencyError,
  webDependencyFailure,
} from "@openducktor/remote-host/effect/web-errors";

type ManagedWebProcess = Bun.Subprocess<"ignore", "inherit", "inherit">;

const scriptPath = fileURLToPath(import.meta.url);
const packageRoot = path.resolve(path.dirname(scriptPath), "..");
const WEB_STOP_TIMEOUT_MS = 30_000;

const sleep = (durationMs: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, durationMs));

const waitForProcessExitEffect = (
  subprocess: Pick<ManagedWebProcess, "exited">,
  timeoutMs: number,
): Effect.Effect<boolean, WebDependencyError> =>
  Effect.tryPromise({
    try: () =>
      Promise.race([subprocess.exited.then(() => true), sleep(timeoutMs).then(() => false)]),
    catch: webDependencyFailure("web-cli-process", "await-exit", { timeoutMs }),
  });

const startWebCliEffect = (
  args: readonly string[],
): Effect.Effect<ManagedWebProcess, WebDependencyError> =>
  Effect.try({
    try: () =>
      Bun.spawn(["node", "dist/cli.js", "--workspace", ...args], {
        cwd: packageRoot,
        detached: process.platform !== "win32",
        stdout: "inherit",
        stderr: "inherit",
        env: { ...process.env, FORCE_COLOR: process.env.FORCE_COLOR ?? "1" },
      }),
    catch: webDependencyFailure("web-cli-process", "spawn", { args }),
  });

const stopWebCliEffect = (webCli: ManagedWebProcess): Effect.Effect<void, WebDependencyError> =>
  Effect.gen(function* () {
    const signal = process.platform === "win32" ? "SIGTERM" : "SIGINT";
    yield* Effect.try({
      try: () => webCli.kill(signal),
      catch: webDependencyFailure("web-cli-process", "terminate", { signal }),
    });
    if (yield* waitForProcessExitEffect(webCli, WEB_STOP_TIMEOUT_MS)) {
      return;
    }

    yield* Effect.try({
      try: () => webCli.kill(9),
      catch: webDependencyFailure("web-cli-process", "force-terminate", { signal: 9 }),
    });
    if (!(yield* waitForProcessExitEffect(webCli, WEB_STOP_TIMEOUT_MS))) {
      return yield* new WebDependencyError({
        dependency: "web-cli-process",
        operation: "force-terminate-timeout",
        message: `Web CLI process did not exit within ${WEB_STOP_TIMEOUT_MS}ms after SIGKILL.`,
        details: { signal: 9, timeoutMs: WEB_STOP_TIMEOUT_MS },
      });
    }
  });

const runWebDevEffect = (
  args: readonly string[] = process.argv.slice(2),
): Effect.Effect<number, WebDependencyError> =>
  Effect.gen(function* () {
    let webCliExited = false;
    let shutdownStarted = false;
    const webCli = yield* startWebCliEffect(args);
    const exited = Promise.withResolvers<number>();

    const shutdown = async (exitCode: number): Promise<void> => {
      if (shutdownStarted) {
        return;
      }
      shutdownStarted = true;
      try {
        await runWebBoundary(stopWebCliEffect(webCli));
        exited.resolve(exitCode);
      } catch (cause) {
        exited.reject(cause);
      }
    };

    void webCli.exited.then(
      (exitCode) => {
        webCliExited = true;
        if (!shutdownStarted) {
          exited.resolve(exitCode);
        }
      },
      (cause: unknown) => {
        webCliExited = true;
        if (!shutdownStarted) {
          shutdownStarted = true;
          exited.reject(cause);
        }
      },
    );

    const handleSigint = (): void => {
      void shutdown(130);
    };
    const handleSigterm = (): void => {
      void shutdown(143);
    };
    // A closed terminal sends SIGHUP. Stop the web CLI so it can stop its runtimes.
    const handleSighup = (): void => {
      void shutdown(129);
    };
    const handleExit = (): void => {
      if (!webCliExited) {
        try {
          webCli.kill();
        } catch (cause) {
          console.error(errorMessage(cause));
        }
      }
    };

    return yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        process.on("SIGINT", handleSigint);
        process.on("SIGTERM", handleSigterm);
        process.on("SIGHUP", handleSighup);
        process.on("exit", handleExit);
      }),
      () =>
        Effect.tryPromise({
          try: () => exited.promise,
          catch: (cause) =>
            cause instanceof WebDependencyError
              ? cause
              : webDependencyFailure("web-dev-supervisor", "await-exit")(cause),
        }),
      () =>
        Effect.sync(() => {
          process.off("SIGINT", handleSigint);
          process.off("SIGTERM", handleSigterm);
          process.off("SIGHUP", handleSighup);
          process.off("exit", handleExit);
        }),
    );
  });

export const runWebDev = (args: readonly string[] = process.argv.slice(2)): Promise<number> =>
  runWebBoundary(runWebDevEffect(args));

if (import.meta.main) {
  const exitCode = await runWebDev().catch((cause: unknown) => {
    console.error(errorMessage(cause));
    return 1;
  });
  process.exit(exitCode);
}
