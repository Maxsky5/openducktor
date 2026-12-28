import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { runnerSecretSchema } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  admitConfigDirScope,
  createFilesystemRemoteApprovalStore,
  createNodeHeadlessServer,
  createNodeStandaloneRunner,
  remoteHostOwnerFromEnvironment,
  resolveOpenDucktorBaseDir,
  runServerOwnerCommand,
} from "@openducktor/host";
import { createNodePtyPort } from "@openducktor/host/node-pty";
import { createChromeForTestingBrowserEngine } from "@openducktor/host/chrome-for-testing";
import {
  createHostCommandLifetime,
  createRemoteAccessController,
  BufferedHostEventBus,
} from "@openducktor/remote-host";
import { createRunnerConnector } from "@openducktor/remote-host/runner-connector";
import { formatHost, isLoopbackHost } from "@openducktor/remote-host/http-origin";
import { errorMessage } from "@openducktor/remote-host/effect/web-errors";
import webPackage from "../package.json";
import { parseServiceOptions } from "./service-options";
import { resolveWebRuntimeDistributionEffect } from "./web-runtime-distribution";
import { resolveWebProvidedToolPathsEffect } from "./web-tool-discovery";
import { gitProviderFetch, trustSystemCertificates } from "./system-trust-store";

const waitForStop = Effect.callback<void>((resume) => {
  const stop = () => resume(Effect.void);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  // The shell and the system can each send SIGHUP when a terminal closes. Keep this handler, so the
  // second signal cannot end the process before it stops its runtimes.
  process.on("SIGHUP", stop);
  return Effect.sync(() => {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    process.off("SIGHUP", stop);
  });
});

const reportFailure = (cause: unknown) => console.error(errorMessage(cause));
const logger = {
  info: (text: string) => Effect.sync(() => console.info(text)),
  success: (text: string) => Effect.sync(() => console.log(text)),
  error: (text: string) => Effect.sync(() => console.error(text)),
};

/** Read the one-use token without putting it in the command, terminal output or history. */
async function promptRunnerToken(): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error(
      "Run registration in a terminal to paste the token, or supply --token <token>.",
    );
  }
  const lines = createInterface({
    input: process.stdin,
    output: new Writable({ write: (_, __, done) => done() }),
    terminal: true,
    historySize: 0,
  });
  lines.once("SIGINT", () => lines.close());
  try {
    process.stderr.write("Paste the registration token and press Enter (input hidden): ");
    for await (const line of lines) {
      const token = line.trim();
      if (!runnerSecretSchema.safeParse(token).success) {
        throw new Error(
          "Invalid registration token. Copy the full token from Runners and try again.",
        );
      }
      return token;
    }
    throw new Error("Runner registration canceled.");
  } finally {
    lines.close();
    process.stderr.write("\n");
  }
}

export const runServiceCli = async (args: string[], packageRoot: string) => {
  const options = parseServiceOptions(args);
  if (options.mode === "runner" && options.server && !options.token) {
    options.token = await promptRunnerToken();
  }
  const environment = {
    ...process.env,
    ...(options.configDir && { OPENDUCKTOR_CONFIG_DIR: options.configDir }),
  };
  admitConfigDirScope("production", false, environment);
  const base = resolveOpenDucktorBaseDir("production", environment);
  const root =
    options.mode === "runner" && !options.configDir ? join(base, "runners", options.profile) : base;
  if (options.mode === "owner") {
    const reply = await Effect.runPromise(
      runServerOwnerCommand(root, options.command, options.instance),
    );
    if (reply.type === "pairing") {
      if (isLoopbackHost(new URL(reply.serverUrl).hostname))
        console.warn(
          "Clients need a network address. Set --remote-endpoint to the HTTPS address of your reverse proxy to pair a device.",
        );
      console.log(
        `Server ${reply.serverUrl}\nPairing code ${reply.code}\nExpires ${reply.expiresAt}`,
      );
    } else if (reply.type === "issued") {
      const { serverUrl, tokenId, expiresAtMs, token } = reply.issued;
      const url = new URL(serverUrl);
      if (url.protocol === "http:" && !isLoopbackHost(url.hostname))
        console.warn(
          "HTTP exposes credentials and work. Use HTTPS. Only pass --allow-http on the runner if you accept this risk for this address on a protected network.",
        );
      console.log(
        `Server ${serverUrl}\nToken ID ${tokenId}\nExpires ${new Date(expiresAtMs).toISOString()}\nRegistration token ${token}`,
      );
    } else if (reply.type === "done")
      console.log(
        options.command.type === "stop-pairing"
          ? "Pairing stopped."
          : "Registration token revoked.",
      );
    else throw new Error("The server did not confirm the requested operation.");
    return;
  }
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const processEnv = { ...environment, OPENDUCKTOR_CONFIG_DIR: root };
        const input = {
          configDirScope: "production" as const,
          processEnv,
          providedToolPaths: yield* resolveWebProvidedToolPathsEffect(),
          runtimeDistribution: yield* resolveWebRuntimeDistributionEffect({
            packageRoot,
            workspaceMode: false,
          }),
          secretKeyFile: options.secretKeyFile && resolve(options.secretKeyFile),
          lifecycleLogger: logger,
          onBackgroundFailure: (error: Error) => Effect.sync(() => reportFailure(error)),
        };
        if (options.mode === "runner") {
          trustSystemCertificates();
          const runner = yield* Effect.acquireRelease(
            createNodeStandaloneRunner({
              ...input,
              clientVersion: webPackage.version,
              mcpBridgeDiscoveryMode: "production",
              terminalPty: createNodePtyPort(),
              processNativeDirectory: join(packageRoot, "dist", "native"),
              browserEngine: ({ configRoot }) =>
                createChromeForTestingBrowserEngine({
                  configRoot,
                  platform: process.platform,
                  arch: process.arch,
                }),
              server: options.server,
              token: options.token,
              allowHttp: options.allowHttp,
              connector: createRunnerConnector((line) => console.warn(line)),
              status: (line) => console.log(line),
            }),
            (runner) => runner.dispose().pipe(Effect.orDie),
          );
          yield* Effect.raceFirst(waitForStop, runner.stopped);
          return;
        }
        const eventBus = new BufferedHostEventBus({ report: ({ cause }) => reportFailure(cause) });
        const server = yield* Effect.acquireRelease(
          createNodeHeadlessServer({
            ...input,
            eventBus,
            gitProviderFetch,
            taskEventPublicationReporter: {
              report: (failure) => Effect.sync(() => reportFailure(failure.cause)),
            },
          }),
          (server) => server.dispose().pipe(Effect.orDie),
        );
        yield* server.initialize();
        const commands = createHostCommandLifetime(server);
        const controller = createRemoteAccessController(
          { ...server, dispatch: commands.dispatch, eventBus },
          {
            shell: "web",
            headless: true,
            appVersion: webPackage.version,
            logger,
            reportFailure,
            approvalStore: createFilesystemRemoteApprovalStore(root).open(
              remoteHostOwnerFromEnvironment("web", processEnv),
            ),
          },
        );
        yield* Effect.addFinalizer(() =>
          controller.close().pipe(Effect.orDie, Effect.ensuring(commands.drain())),
        );
        const state = yield* controller
          .enable(options.listen)
          .pipe(
            Effect.mapError(
              (error) => new Error(`${error.failure.message} ${error.failure.nextAction}`),
            ),
          );
        const bound = state.configuration;
        if (!bound) throw new Error("The server did not report its listening address.");
        console.log(
          `Listening on http://${formatHost(bound.listenHost)}:${bound.listenPort}\nPublic endpoint ${bound.publicEndpoint}\nInstance ${server.hostInstanceId}`,
        );
        yield* waitForStop;
      }),
    ),
  );
};
