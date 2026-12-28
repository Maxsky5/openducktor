import { createMediaPreviews } from "@openducktor/remote-host/media-preview";
import { createLocalAttachmentService } from "../../host/src/application/attachments/local-attachment-service";
import { describe, expect, mock, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { WebSocket as NodeWebSocket } from "ws";
import * as host from "@openducktor/host";
import {
  type HostCommandInputRecord,
  encodeHostChannelFrame,
  HOST_CHANNEL_SUBPROTOCOL,
  REMOTE_PROTOCOL_VERSION,
  splitHostChannelFrame,
  TERMINAL_PROTOCOL_SUBPROTOCOL,
  type TaskEventStreamFrame,
} from "@openducktor/contracts";
import { createHostChannelSession } from "@openducktor/host-client/channel";
import {
  RuntimeQueryError,
  createLocalAttachmentAdapter,
  type EffectHostCommandRouter,
  type EffectNodeHostCommandRouter,
  type HostCommandHandlerError,
  type HostCommandName,
  type HostCommandResult,
  TaskAssetError,
  type TaskAssetReadService,
  TerminalServiceError,
} from "@openducktor/host";
import { Stream, Effect } from "effect";
import { WorkspaceTextFileWriteError } from "../../host/src/application/filesystem/workspace-text-file-service";
import type { WebLogger } from "./logger";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  startNodeFetchServer,
  type NodeFetchServer,
} from "@openducktor/remote-host/node-fetch-server";
import { allowedHostnamesFor, parseHostEffect } from "@openducktor/remote-host/http-origin";
import { createBrowserServiceFake } from "./browser-tabs/browser-service-test-fake";
import type { BrowserPreviewProxies } from "./browser-tabs/browser-preview-proxy";
import { validateLauncherNetworkOptionsEffect } from "./launcher";
import {
  buildBackendUrl,
  buildBrowserBackendUrl,
  readinessHostForBind,
  waitForBackendEffect,
} from "./launcher-support";
import { createTaskEventLeaseManager } from "@openducktor/remote-host/task-event-leases";
import { BufferedHostEventBus } from "@openducktor/remote-host/host-event-bus";
import {
  createHostChannelSocketData,
  type HostChannelReply,
  type HostChannelSocketData,
} from "@openducktor/remote-host/host-channel";
import {
  hostWebSocketHandler,
  type HostWebSocketData,
} from "@openducktor/remote-host/host-websocket-handler";
import { allowedFrontendOrigins, validateFrontendOriginEffect } from "./frontend-origin";
import { stopHostBackend } from "./host-backend-lifecycle";
import { createTaskEventStream } from "../../host/src/events/task-event-stream";
import type { TypescriptHostBackendOptions } from "./typescript-host-backend";

const nativeResponse = await Bun.fetch("data:,");
Object.defineProperty(globalThis, "Response", {
  configurable: true,
  value: nativeResponse.constructor,
});

const {
  handleHostFetch,
  handleTypescriptHostBackendRequest,
  invokeLocalHostCommand,
  resolveAppSessionCookieName,
} = await import("./typescript-host-backend");
const { startTypescriptHostBackend } = await import("./typescript-host-backend");

const APP_TOKEN = "app-token";
const APP_SESSION_COOKIE_NAME = "openducktor_web_session";
const CONTROL_TOKEN = "control-token";
const DEVELOPMENT_INSTANCE_ID = "browser-0123456789ab";
const DEVELOPMENT_APP_SESSION_COOKIE_NAME = `${APP_SESSION_COOKIE_NAME}_${DEVELOPMENT_INSTANCE_ID}`;

class TestServerRequest extends Request {
  override readonly headers: Headers;

  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    this.headers = new Headers(init?.headers);
  }
}

const testLogger: WebLogger = {
  error: () => Effect.void,
  info: () => Effect.void,
  success: () => Effect.void,
};

type TestHostCommandDispatch = (
  command: string,
  args?: HostCommandInputRecord,
) => Effect.Effect<HostCommandResult, HostCommandHandlerError>;

const createTestHostCommandRouter = (
  run: TestHostCommandDispatch = () => Effect.succeed(null),
): EffectHostCommandRouter => {
  function dispatch<Command extends HostCommandName>(
    command: Command,
    args?: HostCommandInputRecord,
  ): Effect.Effect<HostCommandResult<Command>, HostCommandHandlerError>;
  function dispatch(
    command: string,
    args?: HostCommandInputRecord,
  ): Effect.Effect<HostCommandResult, HostCommandHandlerError>;
  function dispatch(
    command: string,
    args?: HostCommandInputRecord,
  ): Effect.Effect<HostCommandResult, HostCommandHandlerError> {
    return run(command, args);
  }

  return { dispose: () => Effect.void, initialize: () => Effect.void, dispatch };
};

const missingTaskAssetReadService: TaskAssetReadService = {
  read: () => Effect.succeed(null),
  readBatch: () => Effect.succeed({ kind: "missing", assetIds: [] }),
};

const unexpectedBrowserPreviews: BrowserPreviewProxies = {
  originFor: () => Promise.reject(new Error("Unexpected browser preview.")),
  close: () => Promise.resolve(),
};

const unexpectedTerminalOperation = (operation: string): Effect.Effect<never> =>
  Effect.die(new Error(`Unexpected terminal service operation: ${operation}`));

const createTestNodeHostCommandRouter = (): EffectNodeHostCommandRouter => ({
  ...createTestHostCommandRouter(),
  hostInstanceId: "test-host",
  runnerFeatures: { subagents: false, modelSelection: false, sessionDraftTools: false },
  localAttachmentService: createLocalAttachmentService(createLocalAttachmentAdapter()),
  localAttachments: createLocalAttachmentAdapter(),
  hostSettings: {
    readRemoteAccessSettings: () => Effect.succeed({ enabled: false, configuration: null }),
    saveRemoteAccessSettings: () => Effect.void,
  },
  taskAssetReadService: missingTaskAssetReadService,
  notificationStream: {
    publishOccurrence: () => {},
    publishHealth: () => {},
    dispose: () => Effect.void,
    subscribe: () => Stream.empty,
  },
  taskEventStream: {
    cursor: () => ({ epoch: "11111111-1111-4111-8111-111111111111", sequence: 0 }),
    reset: () => ({ epoch: "11111111-1111-4111-8111-111111111111", sequence: 0 }),
    acknowledge: () => {},
    publish: () => ({ epoch: "11111111-1111-4111-8111-111111111111", sequence: 0 }),
    subscribe: () => ({
      subscriptionId: "test-subscription",
      resume: () => {},
      replay: () => {},
      replayBoundary: { epoch: "test-epoch", sequence: 0 },
      unsubscribe: () => {},
    }),
  },
  terminalService: {
    acknowledge: () => unexpectedTerminalOperation("acknowledge"),
    acquireTaskCleanup: () => unexpectedTerminalOperation("acquireTaskCleanup"),
    acquireWorkspaceSessionCleanup: () =>
      unexpectedTerminalOperation("acquireWorkspaceSessionCleanup"),
    listBusyInWorkspaceSession: () => unexpectedTerminalOperation("listBusyInWorkspaceSession"),
    attach: () => unexpectedTerminalOperation("attach"),
    close: () => unexpectedTerminalOperation("close"),
    closeByTaskScope: () => unexpectedTerminalOperation("closeByTaskScope"),
    create: () => unexpectedTerminalOperation("create"),
    detach: () => unexpectedTerminalOperation("detach"),
    dispose: () => unexpectedTerminalOperation("dispose"),
    restart: () => unexpectedTerminalOperation("restart"),
    runnerId: TEST_RUNNER_ID,
    hostInstanceId: "test-instance",
    inspectWorkspaceActivity: () => unexpectedTerminalOperation("inspectWorkspaceActivity"),
    list: () => unexpectedTerminalOperation("list"),
    observeActivity: () => unexpectedTerminalOperation("observeActivity"),
    observeList: () => unexpectedTerminalOperation("observeList"),
    preparePathInput: () => unexpectedTerminalOperation("preparePathInput"),
    resize: () => unexpectedTerminalOperation("resize"),
    write: () => unexpectedTerminalOperation("write"),
  },
  browserService: createBrowserServiceFake(),
});

type UpgradeOptions = { host?: string; protocol?: string; cookie?: string | null };

const performWebSocketUpgrade = (
  port: number,
  path: string,
  origin: string,
  {
    host = `127.0.0.1:${port}`,
    protocol = TERMINAL_PROTOCOL_SUBPROTOCOL,
    cookie = `${APP_SESSION_COOKIE_NAME}=${APP_TOKEN}`,
  }: UpgradeOptions = {},
): Promise<string> =>
  new Promise((resolve, reject) => {
    let responseText = "";
    Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        open(socket) {
          socket.write(
            [
              `GET ${path} HTTP/1.1`,
              `Host: ${host}`,
              "Upgrade: websocket",
              "Connection: Upgrade",
              "Sec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==",
              "Sec-WebSocket-Version: 13",
              `Origin: ${origin}`,
              `Sec-WebSocket-Protocol: ${protocol}`,
              ...(cookie === null ? [] : [`Cookie: ${cookie}`]),
              "\r\n",
            ].join("\r\n"),
          );
        },
        data(socket, data) {
          responseText += new TextDecoder().decode(data);
          const headEnd = responseText.indexOf("\r\n\r\n");
          if (headEnd !== -1) {
            socket.end();
            resolve(responseText.slice(0, headEnd));
          }
        },
        error(socket, error) {
          reject(error);
        },
      },
    });
  });

type TestRequestOptions = Partial<{
  appSessionCookieName: string;
  appToken: string;
  controlToken: string;
  taskAssetReadService: TaskAssetReadService;
  beginShutdown: () => void;
  shutdownStarted: boolean;
  stop: () => Promise<void>;
  sessionCookieSecure: boolean;
}>;

const handleTestRequest = (
  request: Request,
  options: TestRequestOptions = {},
): Promise<Response> => {
  const requestInput: Parameters<typeof handleTypescriptHostBackendRequest>[0] = {
    allowedOrigins: new Set(),
    appSessionCookieName: options.appSessionCookieName ?? APP_SESSION_COOKIE_NAME,
    appToken: options.appToken ?? APP_TOKEN,
    browserPreviews: unexpectedBrowserPreviews,
    controlToken: options.controlToken ?? CONTROL_TOKEN,
    taskAssetReadService: options.taskAssetReadService ?? missingTaskAssetReadService,
    localAttachments: createLocalAttachmentAdapter(),
    logger: testLogger,
    request,
    sessionCookieSecure: options.sessionCookieSecure ?? false,
    shutdownStarted: options.shutdownStarted ?? false,
    beginShutdown: options.beginShutdown ?? (() => {}),
    stop: options.stop ?? (async () => {}),
  };
  return Effect.runPromise(handleTypescriptHostBackendRequest(requestInput));
};

/** A local host channel whose commands run on `hostCommandRouter`. */
const createTestChannel = (
  hostCommandRouter: EffectHostCommandRouter = createTestHostCommandRouter(),
): HostChannelSocketData => {
  const nodeRouter = createTestNodeHostCommandRouter();
  return createHostChannelSocketData({
    hostEvents: new BufferedHostEventBus({ report: () => {} }).stream(),
    notifications: nodeRouter.notificationStream,
    leases: createTaskEventLeaseManager({
      taskEventStream: nodeRouter.taskEventStream,
      reportDeliveryFailure: () => {},
    }),
    invoke: (command, args) => invokeLocalHostCommand(hostCommandRouter, command, args),
    refusal: () => null,
    reportFailure: () => {},
  });
};

const invokeTestCommand = (
  hostCommandRouter: EffectHostCommandRouter,
  command: string,
  args: HostCommandInputRecord = {},
): Promise<HostChannelReply> => invokeLocalHostCommand(hostCommandRouter, command, args);

const createProductionCookieTestHarness = () => {
  const router = spyOn(host, "createNodeEffectHostCommandRouter").mockImplementation(() => {
    const baseRouter = createTestNodeHostCommandRouter();
    const nodeRouter: EffectNodeHostCommandRouter = {
      ...baseRouter,
      taskEventStream: createTaskEventStream({ reporter: { report: () => {} } }),
      notificationStream: { ...baseRouter.notificationStream, subscribe: () => Stream.never },
      taskAssetReadService: {
        ...missingTaskAssetReadService,
        read: () =>
          Effect.succeed({
            bytes: new TextEncoder().encode("task asset"),
            mediaType: "image/png",
            headers: {
              "Cache-Control": "private, no-store",
              "Content-Disposition": 'inline; filename="asset.png"',
              "Content-Type": "image/png",
              "X-Content-Type-Options": "nosniff",
            },
          }),
      },
    };
    return Effect.succeed(nodeRouter);
  });
  const backends: Awaited<ReturnType<typeof startTypescriptHostBackend>>[] = [];
  const failures: unknown[] = [];
  return {
    async start(options: Partial<TypescriptHostBackendOptions> = {}) {
      const input: TypescriptHostBackendOptions = {
        port: 0,
        host: "127.0.0.1",
        frontendOrigin: "http://127.0.0.1:1420",
        appToken: crypto.randomUUID(),
        controlToken: CONTROL_TOKEN,
        configDirScope: "test",
        mcpBridgeDiscoveryMode: "production",
        runtimeDistribution: { mode: "source", workspaceRoot: "/repo" },
        deferRemoteStartup: true,
        logger: testLogger,
        onBackgroundFailure: (failure) => failures.push(failure),
        ...options,
      };
      const backend = await startTypescriptHostBackend(input);
      backends.push(backend);
      const url = `http://127.0.0.1:${backend.port}${input.basePath ?? ""}`;
      return {
        ...backend,
        url,
        appToken: input.appToken,
        origin: input.frontendOrigin,
        async establish(cookie = "") {
          const response = await Bun.fetch(`${url}/session`, {
            method: "POST",
            headers: {
              cookie,
              origin: input.frontendOrigin,
              "x-openducktor-app-token": input.appToken,
            },
          });
          expect(response.status).toBe(200);
          const header = response.headers.get("set-cookie")!;
          expect(header).toContain("; HttpOnly; SameSite=Strict; Path=/");
          expect(header).not.toContain("Domain=");
          await response.text();
          return header.split(";")[0]!;
        },
      };
    },
    async close() {
      try {
        await Promise.all(backends.map((backend) => backend.stop()));
        expect(failures).toEqual([]);
      } finally {
        router.mockRestore();
      }
    },
  };
};

const checkCookieChannelStreams = async (url: string, origin: string, cookie: string) => {
  const socket = new NodeWebSocket(
    url.replace(/^http/, "ws") + "/channel",
    [HOST_CHANNEL_SUBPROTOCOL],
    {
      headers: { origin, cookie },
    },
  );
  const session = createHostChannelSession({
    send: (frame) => socket.send(frame),
    handlers: { hostEvent: () => {}, notification: () => {}, newerHostData: null },
    onHandlerError: (cause) => {
      throw cause;
    },
  });
  socket.on("message", (data: Buffer) => session.receive(new Uint8Array(data)));
  socket.on("close", () => session.close(new Error("Test channel closed.")));
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    expect(
      await session.request({ method: "events.open", cursor: null, notificationCursor: null }),
    ).toMatchObject({ hostChanged: false, gaps: [] });
    const received = Promise.withResolvers<TaskEventStreamFrame>();
    const lease = await session.subscribeTaskEvents({ cursor: null }, received.resolve);
    expect(await received.promise).toMatchObject({ type: "snapshot_required" });
    await session.releaseTaskEvents(lease.subscriptionId);
  } finally {
    socket.terminate();
  }
};

describe("TypeScript web host backend", () => {
  const TERMINAL_UPGRADE_FRONTEND_ORIGIN = "http://127.0.0.1:1420";
  const TERMINAL_UPGRADE_BASE_PATH = "/api";

  test("keeps operator CORS, authorization, and HTTP cookies private under an HTTPS network frontend", async () => {
    const router = spyOn(host, "createNodeEffectHostCommandRouter").mockReturnValue(
      Effect.succeed(createTestNodeHostCommandRouter()),
    );
    const failures: unknown[] = [];
    const frontendOrigin = "http://127.0.0.1:1420";
    const backend = await startTypescriptHostBackend({
      port: 0,
      host: "127.0.0.1",
      frontendOrigin,
      remoteFrontendOrigin: "https://machine.ts.net",
      appToken: APP_TOKEN,
      controlToken: CONTROL_TOKEN,
      configDirScope: "test",
      mcpBridgeDiscoveryMode: "production",
      runtimeDistribution: { mode: "source", workspaceRoot: "/repo" },
      deferRemoteStartup: true,
      logger: testLogger,
      onBackgroundFailure: (failure) => failures.push(failure),
    });
    try {
      const base = `http://127.0.0.1:${backend.port}`;
      const checkHealth = async () => {
        const response = await Bun.fetch(`${base}/health`);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true });
      };
      await checkHealth();
      const preflight = await Bun.fetch(`${base}/remote-access`, {
        method: "OPTIONS",
        headers: {
          origin: frontendOrigin,
          "access-control-request-headers": "x-openducktor-app-token",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe(frontendOrigin);
      expect(preflight.headers.get("access-control-allow-headers")).toContain(
        "x-openducktor-app-token",
      );
      const state = await Bun.fetch(`${base}/remote-access`, {
        headers: { origin: frontendOrigin, "x-openducktor-app-token": APP_TOKEN },
      });
      expect(state.status).toBe(200);
      expect(state.headers.get("access-control-allow-origin")).toBe(frontendOrigin);
      expect(state.headers.get("access-control-allow-credentials")).toBe("true");
      expect(await state.json()).toMatchObject({ status: "disabled" });
      const networkChoices = await Bun.fetch(`${base}/remote-access/networks`, {
        headers: { origin: frontendOrigin, "x-openducktor-app-token": APP_TOKEN },
      });
      expect(networkChoices.status).toBe(200);
      expect(networkChoices.headers.get("cache-control")).toBe("no-store");
      expect(Array.isArray(await networkChoices.json())).toBe(true);
      for (const headers of [
        { origin: frontendOrigin },
        { origin: "https://machine.ts.net", "x-openducktor-app-token": APP_TOKEN },
      ]) {
        const refused = await Bun.fetch(`${base}/remote-access/networks`, { headers });
        expect(refused.status).toBe(headers.origin === frontendOrigin ? 401 : 403);
      }
      const unauthorized = await Bun.fetch(`${base}/remote-access`, {
        headers: { origin: frontendOrigin },
      });
      expect(unauthorized.status).toBe(401);
      expect(unauthorized.headers.get("access-control-allow-origin")).toBe(frontendOrigin);
      const network = await Bun.fetch(`${base}/remote-access`, {
        headers: { origin: "https://machine.ts.net", "x-openducktor-app-token": APP_TOKEN },
      });
      expect(network.status).toBe(403);
      const session = await Bun.fetch(`${base}/session`, {
        method: "POST",
        headers: { origin: frontendOrigin, "x-openducktor-app-token": APP_TOKEN },
      });
      expect(session.status).toBe(200);
      expect(session.headers.get("set-cookie")).toContain("HttpOnly; SameSite=Strict");
      expect(session.headers.get("set-cookie")).not.toContain("Secure");
      const enabled = await Effect.runPromise(
        backend.remoteAccess.enable({
          listenHost: "127.0.0.1",
          listenPort: backend.port,
          publicEndpoint: "https://machine.ts.net/api/remote",
        }),
      );
      expect(enabled.status).toBe("available");
      await checkHealth();
      expect((await Bun.fetch(`${base}/api/remote`)).status).toBe(200);
      const negotiation = await Bun.fetch(`${base}/api/remote/connections`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          appVersion: "test",
          clientKind: "browser",
          pairingCode: (await Effect.runPromise(backend.remoteAccess.startPairing())).pairing!.code,
          supportedProtocolVersions: [REMOTE_PROTOCOL_VERSION],
          requiredCapabilities: [],
          optionalCapabilities: [],
        }),
      });
      const connection = await negotiation.json();
      const assetPath = `${base}/task-assets/workspace-1/task-1/description/550e8400-e29b-41d4-a716-446655440000`;
      const remoteWork = await Bun.fetch(assetPath, {
        headers: {
          cookie: `${APP_SESSION_COOKIE_NAME}_other-runner=other-token`,
          "x-openducktor-connection-id": connection.connectionId,
          authorization: `Bearer ${connection.connectionToken}`,
        },
      });
      // The remote handler admits the request and finds no asset.
      expect(remoteWork.status).toBe(404);
      const invalidAdmission = await Bun.fetch(assetPath, {
        headers: { "x-openducktor-connection-id": "expired", "x-openducktor-app-token": APP_TOKEN },
      });
      expect(invalidAdmission.status).toBe(409);
      const privateWork = () =>
        Bun.fetch(`${base}/session`, {
          method: "POST",
          headers: { "x-openducktor-app-token": APP_TOKEN },
        });
      expect((await privateWork()).status).toBe(200);
      const privateState = await Bun.fetch(`${base}/remote-access`, {
        headers: {
          cookie: session.headers.get("set-cookie")!.split(";")[0]!,
          origin: frontendOrigin,
        },
      });
      expect(privateState.status).toBe(200);
      const sharedPreflight = await Bun.fetch(`${base}/remote-access`, {
        method: "OPTIONS",
        headers: {
          origin: frontendOrigin,
          "access-control-request-headers": "x-openducktor-app-token",
        },
      });
      expect(sharedPreflight.headers.get("access-control-allow-headers")).toContain(
        "x-openducktor-app-token",
      );
      await Effect.runPromise(backend.remoteAccess.disable());
      await checkHealth();
      expect((await Bun.fetch(`${base}/api/remote`)).status).toBe(503);
      expect((await privateWork()).status).toBe(200);
      expect(failures).toEqual([]);
    } finally {
      await backend.stop();
      router.mockRestore();
    }
  });

  const createTerminalUpgradeTestServer = (
    basePath = TERMINAL_UPGRADE_BASE_PATH,
    bindHost = "127.0.0.1",
    port = 0,
    shutdownStarted = false,
  ): Promise<NodeFetchServer<HostWebSocketData>> =>
    startNodeFetchServer({
      hostname: bindHost,
      port,
      onError: (cause) => {
        throw cause;
      },
      fetch: (request, requestServer) =>
        handleHostFetch({
          mediaPreviews: createMediaPreviews(),
          allowedHostnames: allowedHostnamesFor({
            bindHost,
            externalUrl: TERMINAL_UPGRADE_FRONTEND_ORIGIN,
          }),
          allowedOrigins: allowedFrontendOrigins(TERMINAL_UPGRADE_FRONTEND_ORIGIN),
          appSessionCookieName: APP_SESSION_COOKIE_NAME,
          appToken: APP_TOKEN,
          browserPreviews: unexpectedBrowserPreviews,
          controlToken: CONTROL_TOKEN,
          createChannel: () => createTestChannel(),
          hostCommandRouter: createTestNodeHostCommandRouter(),
          taskAssetReadService: missingTaskAssetReadService,
          localAttachments: createLocalAttachmentAdapter(),
          logger: testLogger,
          basePath,
          onBackgroundFailure: () => {},
          request,
          server: requestServer,
          sessionCookieSecure: false,
          shutdownStarted,
          beginShutdown: () => {},
          stop: () => Promise.resolve(),
        }),
      websocket: hostWebSocketHandler,
    });

  test("checks the app cookie before it looks up a media stream under a base path", async () => {
    const server = await createTerminalUpgradeTestServer();
    try {
      const url = `http://127.0.0.1:${server.port}${TERMINAL_UPGRADE_BASE_PATH}/media-preview/${crypto.randomUUID()}`;
      expect((await Bun.fetch(url)).status).toBe(401);
      const headers = { cookie: `${APP_SESSION_COOKIE_NAME}=${APP_TOKEN}` };
      expect((await Bun.fetch(url, { headers })).status).toBe(404);
    } finally {
      await server.stop(true);
    }
  });

  test("uses one session cookie name per development instance", () => {
    expect(
      resolveAppSessionCookieName("development", "/config", "http://127.0.0.1:1430", {
        OPENDUCKTOR_DEV_INSTANCE: DEVELOPMENT_INSTANCE_ID,
      }),
    ).toBe(DEVELOPMENT_APP_SESSION_COOKIE_NAME);
    expect(
      resolveAppSessionCookieName("development", "/config", "http://127.0.0.1:1430", {
        OPENDUCKTOR_DEV_INSTANCE: "browser-fedcba987654",
      }),
    ).toBe(`${APP_SESSION_COOKIE_NAME}_browser-fedcba987654`);
    expect(
      resolveAppSessionCookieName("production", "/config", "http://127.0.0.1:1430", {
        OPENDUCKTOR_DEV_INSTANCE: DEVELOPMENT_INSTANCE_ID,
      }),
    ).toMatch(/^openducktor_web_session_[a-f0-9]{24}$/);
  });

  test("scopes production cookie names to the resolved root and browser endpoint", async () => {
    const harness = createProductionCookieTestHarness();
    try {
      const root = path.join(process.cwd(), "cookie-test-root");
      const config = { processEnv: { OPENDUCKTOR_CONFIG_DIR: root }, basePath: "/one" };
      const first = await harness.start(config);
      const cookieName = async (runner: typeof first) => (await runner.establish()).split("=")[0]!;
      const original = await cookieName(first);
      const sameEndpoint = await harness.start({
        ...config,
        processEnv: { OPENDUCKTOR_CONFIG_DIR: `${root}/../cookie-test-root` },
      });
      expect(await cookieName(sameEndpoint)).toBe(original);
      const otherRoot = await harness.start({
        ...config,
        processEnv: { OPENDUCKTOR_CONFIG_DIR: `${root}-other` },
      });
      const otherPath = await harness.start({ ...config, basePath: "/two" });
      const otherOrigin = await harness.start({
        ...config,
        frontendOrigin: "https://127.0.0.1:1420",
      });
      const names = [
        original,
        await cookieName(otherRoot),
        await cookieName(otherPath),
        await cookieName(otherOrigin),
      ];
      expect(new Set(names).size).toBe(4);
      const secure = await Bun.fetch(`${otherOrigin.url}/session`, {
        method: "POST",
        headers: { "x-openducktor-app-token": otherOrigin.appToken },
      });
      expect(secure.headers.get("set-cookie")).toContain("; Secure");
      await secure.text();
    } finally {
      await harness.close();
    }
  });

  test.each([false, true])(
    "keeps production cookies independent with base paths %s",
    async (prefixed) => {
      const harness = createProductionCookieTestHarness();
      const stageDirectory = createLocalAttachmentAdapter().stageDirectory();
      await mkdir(stageDirectory, { recursive: true });
      const directory = await mkdtemp(path.join(stageDirectory, "cookie-test-"));
      const preview = path.join(directory, "preview.txt");
      await writeFile(preview, "attachment preview");
      try {
        const first = await harness.start(prefixed ? { basePath: "/one" } : {});
        const second = await harness.start(prefixed ? { basePath: "/two" } : {});
        const runners = [first, second];
        const jar = new Map<string, string>();
        const cookieHeader = () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
        const establish = async (runner: typeof first) => {
          const cookie = await runner.establish(cookieHeader());
          const separator = cookie.indexOf("=");
          jar.set(cookie.slice(0, separator), cookie.slice(separator + 1));
          return cookie;
        };
        const checkRunner = async (runner: typeof first) => {
          for (const prefix of new Set(["", new URL(runner.url).pathname.replace(/\/$/, "")])) {
            const base = `http://127.0.0.1:${runner.port}${prefix}`;
            for (const [route, body] of [
              [
                "/task-assets/workspace-1/task-1/description/550e8400-e29b-41d4-a716-446655440000",
                "task asset",
              ],
              [
                `/local-attachment-preview?path=${encodeURIComponent(preview)}`,
                "attachment preview",
              ],
            ] as const) {
              const response = await Bun.fetch(`${base}${route}`, {
                headers: { cookie: cookieHeader() },
              });
              expect(response.status).toBe(200);
              expect(await response.text()).toBe(body);
            }
            const state = await Bun.fetch(`${base}/remote-access`, {
              headers: { cookie: cookieHeader(), "x-openducktor-app-token": runner.appToken },
            });
            expect(state.status).toBe(200);
            expect(await state.json()).toMatchObject({ status: "disabled" });
            expect(
              await performWebSocketUpgrade(runner.port, `${prefix}/terminal`, runner.origin, {
                cookie: cookieHeader(),
              }),
            ).toContain("101 Switching Protocols");
            await checkCookieChannelStreams(base, runner.origin, cookieHeader());
          }
        };
        for (const order of [runners, [...runners].reverse()]) {
          jar.clear();
          for (const runner of [...order, ...order]) await establish(runner);
          expect(jar.size).toBe(2);
          for (const runner of runners) await checkRunner(runner);
        }
        const oldCookie = await establish(first);
        const name = oldCookie.split("=")[0]!;
        expect(name).toMatch(/^openducktor_web_session_[a-f0-9]{24}$/);
        expect(name).not.toContain(first.appToken);
        for (const [cookie, status] of [
          ["", 401],
          [await second.establish(), 401],
          [`${APP_SESSION_COOKIE_NAME}=${first.appToken}`, 401],
          [`${name}=stale-token`, 403],
          [`${name}=${second.appToken}`, 403],
        ] as const) {
          for (const route of [
            "/remote-access",
            "/local-attachment-preview",
            "/task-assets/workspace-1/task-1/description/550e8400-e29b-41d4-a716-446655440000",
          ]) {
            const response = await Bun.fetch(`${first.url}${route}`, { headers: { cookie } });
            expect(response.status).toBe(status);
            await response.text();
          }
          for (const [route, protocol] of [
            ["/terminal", TERMINAL_PROTOCOL_SUBPROTOCOL],
            ["/channel", HOST_CHANNEL_SUBPROTOCOL],
          ] as const) {
            expect(
              await performWebSocketUpgrade(first.port, route, first.origin, { cookie, protocol }),
            ).toContain("401");
          }
        }
        const invalidCookieWithHeader = await Bun.fetch(`${first.url}/remote-access`, {
          headers: { cookie: `${name}=wrong`, "x-openducktor-app-token": first.appToken },
        });
        expect(invalidCookieWithHeader.status).toBe(403);
        await invalidCookieWithHeader.text();
        await first.stop();
        const restartOptions: Partial<TypescriptHostBackendOptions> = { port: first.port };
        if (prefixed) restartOptions.basePath = "/one";
        const restarted = await harness.start(restartOptions);
        const stale = await Bun.fetch(`${restarted.url}/remote-access`, {
          headers: { cookie: cookieHeader() },
        });
        expect(stale.status).toBe(403);
        await stale.text();
        await checkRunner(second);
        expect((await establish(restarted)).split("=")[0]).toBe(name);
        expect(restarted.appToken).not.toBe(first.appToken);
        for (const runner of [restarted, second]) await checkRunner(runner);
      } finally {
        await harness.close();
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  test("serves health and development session routes without opening a server", async () => {
    const health = await handleTestRequest(new Request("http://127.0.0.1/health"));
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const session = await handleTestRequest(
      new Request("http://127.0.0.1/session", {
        method: "POST",
        headers: { "x-openducktor-app-token": APP_TOKEN },
      }),
      { appSessionCookieName: DEVELOPMENT_APP_SESSION_COOKIE_NAME },
    );
    expect(session.status).toBe(200);
    expect(session.headers.get("set-cookie")).toContain(
      `${DEVELOPMENT_APP_SESSION_COOKIE_NAME}=${APP_TOKEN}`,
    );
    expect(session.headers.get("set-cookie")).toContain("HttpOnly; SameSite=Strict; Path=/");
    expect(session.headers.get("set-cookie")).not.toContain("Secure");
  });

  test("marks the session cookie Secure when the frontend origin uses https", async () => {
    const session = await handleTestRequest(
      new Request("http://127.0.0.1/session", {
        method: "POST",
        headers: { "x-openducktor-app-token": APP_TOKEN },
      }),
      {
        appSessionCookieName: DEVELOPMENT_APP_SESSION_COOKIE_NAME,
        sessionCookieSecure: true,
      },
    );
    expect(session.status).toBe(200);
    expect(session.headers.get("set-cookie")).toContain(
      `${DEVELOPMENT_APP_SESSION_COOKIE_NAME}=${APP_TOKEN}; HttpOnly; SameSite=Strict; Path=/; Secure`,
    );
  });

  test.each(["/api", "/api/"])(
    "routes normalized launcher base path %s with session requests and WebSocket upgrades",
    async (rawBasePath) => {
      const basePath = await Effect.runPromise(
        validateLauncherNetworkOptionsEffect({
          basePath: rawBasePath,
          bindHost: "127.0.0.1",
          externalUrl: TERMINAL_UPGRADE_FRONTEND_ORIGIN,
        }),
      );
      expect(basePath).toBe("/api");
      const server = await createTerminalUpgradeTestServer(basePath);

      try {
        const port = server.port;
        if (port === undefined) {
          throw new Error("Expected the test server to expose a port.");
        }
        const externalUrl = `http://127.0.0.1:${port}/`;
        const { browserUrl } = buildBrowserBackendUrl(
          basePath,
          externalUrl,
          externalUrl,
          "127.0.0.1",
          port,
        );
        expect(new URL(`${browserUrl}/session`).pathname).toBe("/api/session");
        const session = await Bun.fetch(`${browserUrl}/session`, {
          method: "POST",
          headers: { "x-openducktor-app-token": APP_TOKEN },
        });
        expect(session.status).toBe(200);
        await session.text();
        const channelHead = await performWebSocketUpgrade(
          port,
          `${TERMINAL_UPGRADE_BASE_PATH}/channel`,
          TERMINAL_UPGRADE_FRONTEND_ORIGIN,
          { protocol: HOST_CHANNEL_SUBPROTOCOL },
        );
        expect(channelHead).toContain("101 Switching Protocols");
        expect(channelHead).toContain(`Sec-WebSocket-Protocol: ${HOST_CHANNEL_SUBPROTOCOL}`);
        const responseHead = await performWebSocketUpgrade(
          port,
          `${TERMINAL_UPGRADE_BASE_PATH}/terminal`,
          TERMINAL_UPGRADE_FRONTEND_ORIGIN,
        );
        expect(responseHead).toContain("101 Switching Protocols");
        expect(responseHead).toContain(`Sec-WebSocket-Protocol: ${TERMINAL_PROTOCOL_SUBPROTOCOL}`);
      } finally {
        await server.stop(true);
      }
    },
  );

  /**
   * A wildcard bind can get a port that another process holds on ::1, which then takes the ::1
   * connections. A port that ::1 gave out has no such owner. The dual-stack bind also needs the
   * IPv4 port, which another process can hold, so a busy port gets a new loopback port.
   */
  const startWildcardServerOnLoopbackPort = async (bindHost: string) => {
    for (let attempt = 1; ; attempt += 1) {
      const loopback = await createTerminalUpgradeTestServer("/api", "::1");
      const loopbackPort = loopback.port;
      await loopback.stop(true);
      try {
        return await createTerminalUpgradeTestServer("/api", bindHost, loopbackPort);
      } catch (cause) {
        const portInUse = cause instanceof Error && "code" in cause && cause.code === "EADDRINUSE";
        if (!portInUse || attempt === 5) throw cause;
      }
    }
  };

  test("probes a normalized IPv6 wildcard bind through the allowed loopback Host", async () => {
    const bindHost = await Effect.runPromise(parseHostEffect("::", "--host", true));
    const server = await startWildcardServerOnLoopbackPort(bindHost);
    try {
      const port = server.port;
      if (port === undefined) throw new Error("Expected the test server to expose a port.");
      // Connect through ::1 on every OS, with the Host that each readiness URL sends.
      for (const [host, status] of [
        ["[::]", 200],
        ["[::1]", 200],
        ["unknown.example", 403],
      ] as const) {
        const response = await Bun.fetch(`http://[::1]:${port}/health`, {
          headers: { host: `${host}:${port}` },
        });
        expect(response.status).toBe(status);
        await response.text();
      }
      await waitForBackendEffect(
        buildBackendUrl(port, readinessHostForBind(bindHost)),
        APP_TOKEN,
        1000,
        {
          exited: new Promise<number>(() => {}),
        },
      ).pipe(Effect.runPromise);
    } finally {
      await server.stop(true);
    }
  });

  test("rejects terminal upgrades when the Host header is not allowed", async () => {
    const server = await createTerminalUpgradeTestServer();

    try {
      const port = server.port;
      if (port === undefined) {
        throw new Error("Expected the test server to expose a port.");
      }
      const responseHead = await performWebSocketUpgrade(
        port,
        `${TERMINAL_UPGRADE_BASE_PATH}/terminal`,
        TERMINAL_UPGRADE_FRONTEND_ORIGIN,
        { host: "evil.example" },
      );
      expect(responseHead).toContain("403");
    } finally {
      await server.stop(true);
    }
  });

  test("probes a mapped wildcard directly even when the environment proxies loopback", async () => {
    const bindHost = await Effect.runPromise(parseHostEffect("[::ffff:0.0.0.0]", "--host"));
    const server = await createTerminalUpgradeTestServer("/api", bindHost);
    let proxyRequests = 0;
    const proxy = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        // A proxied request names another origin. Another local client can reach this reused
        // loopback port directly, and that request is not proxy traffic.
        if (new URL(request.url).port !== String(proxy.port)) proxyRequests += 1;
        return new Response("test proxy", { status: 503 });
      },
    });
    const proxyUrl = `http://127.0.0.1:${proxy.port}`;
    const proxyEnvironment = {
      HTTP_PROXY: proxyUrl,
      http_proxy: proxyUrl,
      HTTPS_PROXY: proxyUrl,
      https_proxy: proxyUrl,
      ALL_PROXY: proxyUrl,
      all_proxy: proxyUrl,
      NO_PROXY: "unrelated.invalid",
      no_proxy: "unrelated.invalid",
    };
    const previous = Object.keys(proxyEnvironment).map((key) => [key, process.env[key]] as const);
    try {
      Object.assign(process.env, proxyEnvironment);
      const control = await Bun.fetch("http://proxy-check.invalid/", {
        signal: AbortSignal.timeout(2_000),
      });
      expect(control.status).toBe(503);
      expect(await control.text()).toBe("test proxy");
      const readinessHost = readinessHostForBind(bindHost);
      expect(readinessHost).toBe("127.0.0.1");
      await Effect.runPromise(
        waitForBackendEffect(buildBackendUrl(server.port, readinessHost), APP_TOKEN, 2_000, {
          exited: new Promise(() => {}),
        }),
      );
      expect(proxyRequests).toBe(1);
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await server.stop(true);
      await proxy.stop(true);
    }
  }, 10_000);

  test.each(["runner.localhost", "nested.runner.localhost", "127.0.0.2", "[::ffff:7f00:1]"])(
    "rejects unconfigured Host and Origin %s",
    async (hostname) => {
      const server = await createTerminalUpgradeTestServer();
      try {
        for (const headers of [
          { host: `${hostname}:${server.port}` },
          { origin: `http://${hostname}:1420` },
        ]) {
          const response = await Bun.fetch(`http://127.0.0.1:${server.port}/session`, {
            method: "POST",
            headers: { ...headers, "x-openducktor-app-token": APP_TOKEN },
          });
          expect(response.status).toBe(403);
          await response.text();
        }
      } finally {
        await server.stop(true);
      }
    },
  );

  test("runs a command over a base-prefixed host channel", async () => {
    const server = await startNodeFetchServer({
      hostname: "127.0.0.1",
      port: 0,
      onError: (cause) => {
        throw cause;
      },
      fetch: (request, requestServer) =>
        handleHostFetch({
          mediaPreviews: createMediaPreviews(),
          allowedHostnames: allowedHostnamesFor({ bindHost: "127.0.0.1", externalUrl: undefined }),
          allowedOrigins: allowedFrontendOrigins(TERMINAL_UPGRADE_FRONTEND_ORIGIN),
          appSessionCookieName: APP_SESSION_COOKIE_NAME,
          appToken: APP_TOKEN,
          browserPreviews: unexpectedBrowserPreviews,
          controlToken: CONTROL_TOKEN,
          createChannel: () =>
            createTestChannel(createTestHostCommandRouter(() => Effect.succeed("linux"))),
          hostCommandRouter: createTestNodeHostCommandRouter(),
          taskAssetReadService: missingTaskAssetReadService,
          localAttachments: createLocalAttachmentAdapter(),
          logger: testLogger,
          basePath: "/api",
          onBackgroundFailure: () => {},
          request,
          server: requestServer,
          sessionCookieSecure: false,
          shutdownStarted: false,
          beginShutdown: () => {},
          stop: () => Promise.resolve(),
        }),
      websocket: hostWebSocketHandler,
    });
    const socket = new NodeWebSocket(
      `ws://127.0.0.1:${server.port}/api/channel`,
      [HOST_CHANNEL_SUBPROTOCOL],
      {
        headers: {
          origin: TERMINAL_UPGRADE_FRONTEND_ORIGIN,
          cookie: `${APP_SESSION_COOKIE_NAME}=${APP_TOKEN}`,
        },
      },
    );
    try {
      const reply = new Promise<{ header: string; body: string | null }>((resolve, reject) => {
        socket.once("message", (data: Buffer) => {
          const frame = splitHostChannelFrame(new Uint8Array(data));
          resolve({
            header: frame.header,
            body: frame.body === null ? null : new TextDecoder().decode(frame.body),
          });
        });
        socket.once("error", reject);
      });
      await new Promise<void>((resolve, reject) => {
        socket.once("open", () => resolve());
        socket.once("error", reject);
      });
      socket.send(
        encodeHostChannelFrame({
          type: "request",
          id: 7,
          method: "invoke",
          command: "system_get_platform",
          args: {},
        }),
      );
      expect(await reply).toEqual({
        header: JSON.stringify({ type: "result", id: 7 }),
        body: JSON.stringify("linux"),
      });
    } finally {
      socket.close();
      await server.stop(true);
    }
  });

  test.each([
    { name: "a foreign origin", origin: "https://evil.example", options: {}, status: "403" },
    { name: "a missing session cookie", options: { cookie: null }, status: "401" },
    {
      name: "a wrong session cookie",
      options: { cookie: `${APP_SESSION_COOKIE_NAME}=wrong` },
      status: "401",
    },
    { name: "another subprotocol", options: { protocol: "openducktor-channel.v0" }, status: "426" },
  ])("refuses a host channel upgrade with $name", async ({ origin, options, status }) => {
    const server = await createTerminalUpgradeTestServer();
    try {
      const responseHead = await performWebSocketUpgrade(
        server.port,
        `${TERMINAL_UPGRADE_BASE_PATH}/channel`,
        origin ?? TERMINAL_UPGRADE_FRONTEND_ORIGIN,
        { protocol: HOST_CHANNEL_SUBPROTOCOL, ...options },
      );
      expect(responseHead.split("\r\n")[0]).toContain(status);
    } finally {
      await server.stop(true);
    }
  });

  test.each(["/channel", "/terminal"])(
    "refuses %s upgrades after shutdown starts",
    async (path) => {
      const server = await createTerminalUpgradeTestServer(
        TERMINAL_UPGRADE_BASE_PATH,
        "127.0.0.1",
        0,
        true,
      );
      try {
        const responseHead = await performWebSocketUpgrade(
          server.port,
          `${TERMINAL_UPGRADE_BASE_PATH}${path}`,
          TERMINAL_UPGRADE_FRONTEND_ORIGIN,
          {
            protocol:
              path === "/channel" ? HOST_CHANNEL_SUBPROTOCOL : TERMINAL_PROTOCOL_SUBPROTOCOL,
          },
        );
        expect(responseHead.split("\r\n")[0]).toContain("503");
      } finally {
        await server.stop(true);
      }
    },
  );

  test("rejects invalid browser frontend origins before opening a host port", () => {
    expect(() => Effect.runSync(validateFrontendOriginEffect("ftp://127.0.0.1:1420"))).toThrow(
      "browser frontend origin must use http or https",
    );
    expect(() =>
      Effect.runSync(validateFrontendOriginEffect("http://user:pass@127.0.0.1:1420")),
    ).toThrow("browser frontend origin must not include credentials");
  });

  test("accepts remote and https browser frontend origins for network deployments", () => {
    expect(Effect.runSync(validateFrontendOriginEffect("http://100.64.0.1:1420"))).toBe(
      "http://100.64.0.1:1420",
    );
    expect(Effect.runSync(validateFrontendOriginEffect("https://machine.ts.net:443"))).toBe(
      "https://machine.ts.net",
    );
    expect(allowedFrontendOrigins("http://100.64.0.1:1420")).toEqual(
      new Set([
        "http://100.64.0.1:1420",
        "http://127.0.0.1:1420",
        "http://localhost:1420",
        "http://[::1]:1420",
      ]),
    );
    expect(allowedFrontendOrigins("https://machine.ts.net")).toEqual(
      new Set([
        "https://machine.ts.net",
        "http://127.0.0.1:443",
        "http://localhost:443",
        "http://[::1]:443",
      ]),
    );
    expect(allowedFrontendOrigins("https://machine.ts.net", 1420)).toEqual(
      new Set([
        "https://machine.ts.net",
        "http://127.0.0.1:1420",
        "http://localhost:1420",
        "http://[::1]:1420",
      ]),
    );
    expect(allowedFrontendOrigins("http://100.64.0.1:80")).toEqual(
      new Set(["http://100.64.0.1", "http://127.0.0.1", "http://localhost", "http://[::1]"]),
    );
  });

  test.each([
    "https://machine.ts.net.",
    "https://machine.ts.net.:443",
    "https://machine.ts.net.:8443",
    "http://machine.ts.net.:80",
  ])("allows configured and canonical CORS origins for %s", async (frontendOrigin) => {
    const configured = new URL(frontendOrigin);
    const canonical = new URL(frontendOrigin);
    canonical.hostname = "machine.ts.net";
    const allowedOrigins = allowedFrontendOrigins(frontendOrigin, 1420);
    expect(allowedOrigins).toEqual(
      new Set([
        configured.origin,
        canonical.origin,
        "http://127.0.0.1:1420",
        "http://localhost:1420",
        "http://[::1]:1420",
      ]),
    );
    for (const origin of [
      configured.origin,
      canonical.origin,
      "https://unknown.example",
      "https://sub.machine.ts.net",
    ]) {
      const response = await Effect.runPromise(
        handleTypescriptHostBackendRequest({
          allowedOrigins,
          appSessionCookieName: APP_SESSION_COOKIE_NAME,
          appToken: APP_TOKEN,
          browserPreviews: unexpectedBrowserPreviews,
          controlToken: CONTROL_TOKEN,
          taskAssetReadService: missingTaskAssetReadService,
          localAttachments: createLocalAttachmentAdapter(),
          logger: testLogger,
          request: new TestServerRequest("http://127.0.0.1/session", {
            method: "OPTIONS",
            headers: { origin, "access-control-request-method": "POST" },
          }),
          sessionCookieSecure: configured.protocol === "https:",
          shutdownStarted: false,
          beginShutdown: () => {},
          stop: async () => {},
        }),
      );
      const allowed = origin === configured.origin || origin === canonical.origin;
      expect(response.status).toBe(allowed ? 204 : 403);
      expect(response.headers.get("access-control-allow-origin")).toBe(allowed ? origin : null);
    }
  });

  test("returns successful host command results without changing their shape", async () => {
    const hostCommandRouter = createTestHostCommandRouter(() => Effect.succeed("linux"));

    expect(await invokeTestCommand(hostCommandRouter, "system_get_platform")).toEqual({
      result: "linux",
    });
  });

  test("interrupts the command and runs its cleanup when the signal aborts", async () => {
    let cleanedUp = false;
    const started = Promise.withResolvers<void>();
    const hostCommandRouter = createTestHostCommandRouter(() =>
      Effect.sync(() => started.resolve()).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            cleanedUp = true;
          }),
        ),
      ),
    );
    const cancel = new AbortController();
    const reply = invokeLocalHostCommand(
      hostCommandRouter,
      "workspace_get_git_provider_context",
      {},
      cancel.signal,
    );
    await started.promise;
    cancel.abort(new Error("The client cancelled the request."));
    await reply;

    expect(cleanedUp).toBe(true);
  });

  test("fails only the command when it dies with a defect", async () => {
    const hostCommandRouter = createTestHostCommandRouter(() => Effect.die(new Error("boom")));

    expect(await invokeTestCommand(hostCommandRouter, "system_get_platform")).toEqual({
      error: { kind: "host", response: { message: "boom" } },
    });
  });

  test("keeps structured terminal failures of a host command", async () => {
    const hostCommandRouter = createTestHostCommandRouter(() =>
      Effect.fail(
        new TerminalServiceError({
          code: "unsupported_runtime",
          operation: "create",
          message: "Interactive terminals are unavailable in this runtime.",
          workingDir: "/repo/worktree",
        }),
      ),
    );

    const reply = await invokeTestCommand(hostCommandRouter, "terminal_create", {
      workingDir: "/repo/worktree",
      context: {},
    });

    expect(reply).toEqual({
      error: {
        kind: "host",
        response: {
          message: "Interactive terminals are unavailable in this runtime.",
          failure: {
            kind: "terminal",
            terminalFailure: {
              code: "unsupported_runtime",
              message: "Interactive terminals are unavailable in this runtime.",
              workingDir: "/repo/worktree",
            },
          },
        },
      },
    });
  });

  test("keeps workspace write failures of a host command", async () => {
    const hostCommandRouter = createTestHostCommandRouter(() =>
      Effect.fail(
        new WorkspaceTextFileWriteError({
          message: "The file changed after it was loaded.",
          failure: {
            code: "stale_revision",
            message: "The file changed after it was loaded.",
            rootPath: "/repo",
            relativePath: "src/file.ts",
          },
        }),
      ),
    );

    const reply = await invokeTestCommand(hostCommandRouter, "filesystem_write_text_file", {
      rootPath: "/repo",
      relativePath: "src/file.ts",
      contents: "draft",
      revision: "sha256:old",
    });

    expect(reply).toEqual({
      error: {
        kind: "host",
        response: {
          message: "The file changed after it was loaded.",
          failure: {
            kind: "workspace_text_file_write",
            workspaceTextFileWriteFailure: {
              code: "stale_revision",
              message: "The file changed after it was loaded.",
              rootPath: "/repo",
              relativePath: "src/file.ts",
            },
          },
        },
      },
    });
  });

  test("keeps runtime query identity and history diagnostics of a host command", async () => {
    const failure = {
      code: "invalid_runtime_response" as const,
      operation: "load session history",
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/worktree",
      externalSessionId: "thread-1",
      summary: "Could not load session history.",
      detail: "Check the host runtime logs.",
      sessionHistoryFailure: {
        code: "invalid_runtime_response" as const,
        summary: "Codex returned invalid conversation history.",
        detail: "A history item has an invalid shape.",
        diagnosticId: "diagnostic-1",
        method: "thread/turns/list" as const,
        pageCursor: null,
      },
    };
    const hostCommandRouter = createTestHostCommandRouter(() =>
      Effect.fail(new RuntimeQueryError({ message: failure.detail, failure })),
    );
    const reply = await invokeTestCommand(hostCommandRouter, "agent_runtime_load_session_history", {
      input: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "codex",
        workingDirectory: "/repo/worktree",
        externalSessionId: "thread-1",
      },
    });
    expect(reply).toEqual({
      error: {
        kind: "host",
        response: {
          message: failure.detail,
          failure: { kind: "runtime_query", runtimeQueryFailure: failure },
        },
      },
    });
  });

  test("keeps structured task asset failures of a host command", async () => {
    const assetId = "550e8400-e29b-41d4-a716-446655440000";
    const hostCommandRouter = createTestHostCommandRouter(() =>
      Effect.fail(
        new TaskAssetError({
          operation: "update",
          code: "partial_state",
          taskId: "task-1",
          assetIds: [assetId],
          failedPhase: "compensate_update",
          durableState: "unknown",
          retryAllowed: false,
          message: "Refresh before continuing.",
        }),
      ),
    );

    expect(await invokeTestCommand(hostCommandRouter, "task_update")).toMatchObject({
      error: {
        kind: "host",
        response: {
          failure: {
            kind: "task_asset",
            taskAssetFailure: {
              code: "partial_state",
              taskId: "task-1",
              assetIds: [assetId],
              retryAllowed: false,
            },
          },
        },
      },
    });
  });

  test("isolates buffered bus delivery failures after accepting and buffering the event", () => {
    const failure = new Error("first listener failed");
    const reported: unknown[] = [];
    const eventBus = new BufferedHostEventBus({
      report: ({ cause }) => reported.push(cause),
    });
    const observed: unknown[] = [];
    const stopFailures = eventBus.subscribeDeliveryFailures((value) => observed.push(value));
    const received = mock(() => {});
    const unsubscribeReceived = eventBus.subscribe("openducktor://run-event", received);
    eventBus.subscribe("openducktor://run-event", () => {
      throw failure;
    });
    let unsubscribeDuringDelivery = () => {};
    eventBus.subscribe("openducktor://run-event", () => unsubscribeDuringDelivery());
    unsubscribeDuringDelivery = unsubscribeReceived;

    expect(() =>
      eventBus.publish({
        channel: "openducktor://run-event",
        payload: { type: "autopilot_failure", failure: null },
      }),
    ).not.toThrow();
    expect(received).toHaveBeenCalledWith({
      channel: "openducktor://run-event",
      payload: { type: "autopilot_failure", failure: null },
    });
    expect(reported).toEqual([failure]);
    expect(observed).toEqual([{ channel: "openducktor://run-event", cause: failure }]);
    stopFailures();
    expect(eventBus.stream().replayAfter(0).events).toHaveLength(1);
  });

  test("resolves host backend exit after stop server failures", async () => {
    const resolvedExitCodes: number[] = [];

    await expect(
      stopHostBackend({
        disposeHost: () => Effect.void,
        logger: testLogger,
        resolveExited: (exitCode) => {
          resolvedExitCodes.push(exitCode);
        },
        stopServer: () => {
          throw new Error("stop server failed");
        },
      }),
    ).rejects.toMatchObject({ _tag: "WebOperationError" });
    expect(resolvedExitCodes).toEqual([1]);
  });

  test("resolves host backend exit after asynchronous stop server failures", async () => {
    const resolvedExitCodes: number[] = [];

    await expect(
      stopHostBackend({
        disposeHost: () => Effect.void,
        logger: testLogger,
        resolveExited: (exitCode) => {
          resolvedExitCodes.push(exitCode);
        },
        stopServer: async () => {
          throw new Error("async stop server failed");
        },
      }),
    ).rejects.toMatchObject({
      _tag: "WebOperationError",
      operation: "web.host.stop-server",
    });
    expect(resolvedExitCodes).toEqual([1]);
  });

  test("stops the backend and resolves exit when failure logging rejects", async () => {
    const persistenceError = new Error(
      "openducktor.logs.append failed for /tmp/openducktor-web.log",
    );
    const resolvedExitCodes: number[] = [];
    let stopCalls = 0;

    await expect(
      stopHostBackend({
        disposeHost: () => Effect.fail(new Error("host disposal failed")),
        logger: {
          error: () => Effect.fail(persistenceError),
          info: () => Effect.void,
          success: () => Effect.void,
        },
        resolveExited: (exitCode) => {
          resolvedExitCodes.push(exitCode);
        },
        stopServer: () => {
          stopCalls += 1;
        },
      }),
    ).rejects.toMatchObject({
      _tag: "WebOperationError",
      operation: "web.host.shutdown",
      details: {
        failures: [
          expect.objectContaining({ message: "host disposal failed" }),
          expect.objectContaining({
            _tag: "WebResourceError",
            cause: persistenceError,
            resource: "persistent-log",
          }),
        ],
      },
    });

    expect(stopCalls).toBe(1);
    expect(resolvedExitCodes).toEqual([1]);
  });

  test("rejects missing or invalid backend auth through typed route errors", async () => {
    const sessionMissing = await handleTestRequest(
      new Request("http://127.0.0.1/session", { method: "POST" }),
    );
    expect(sessionMissing.status).toBe(401);
    expect(await sessionMissing.json()).toEqual({
      error: "Missing OpenDucktor web host app token.",
      message: "Missing OpenDucktor web host app token.",
    });

    const sessionInvalid = await handleTestRequest(
      new Request("http://127.0.0.1/session", {
        method: "POST",
        headers: { "x-openducktor-app-token": "wrong" },
      }),
    );
    expect(sessionInvalid.status).toBe(403);
    expect(await sessionInvalid.json()).toEqual({
      error: "Invalid OpenDucktor web host app token.",
      message: "Invalid OpenDucktor web host app token.",
    });

    let stopCalls = 0;
    const stop = async () => {
      stopCalls += 1;
    };
    const shutdownMissing = await handleTestRequest(
      new Request("http://127.0.0.1/shutdown", { method: "POST" }),
      { stop },
    );
    expect(shutdownMissing.status).toBe(401);
    expect(await shutdownMissing.json()).toEqual({
      error: "Missing OpenDucktor web host control token.",
      message: "Missing OpenDucktor web host control token.",
    });
    expect(stopCalls).toBe(0);

    const shutdownInvalid = await handleTestRequest(
      new Request("http://127.0.0.1/shutdown", {
        method: "POST",
        headers: { "x-openducktor-control-token": "wrong" },
      }),
      { stop },
    );
    expect(shutdownInvalid.status).toBe(403);
    expect(await shutdownInvalid.json()).toEqual({
      error: "Invalid OpenDucktor web host control token.",
      message: "Invalid OpenDucktor web host control token.",
    });
    expect(stopCalls).toBe(0);

    const previewUrl = "http://127.0.0.1/local-attachment-preview?path=/tmp/file";
    const previewMissing = await handleTestRequest(new Request(previewUrl));
    expect(previewMissing.status).toBe(401);
    expect(await previewMissing.json()).toEqual({
      error: "Missing OpenDucktor web host app token.",
      message: "Missing OpenDucktor web host app token.",
    });

    const previewInvalid = await handleTestRequest(
      new TestServerRequest(previewUrl, {
        headers: new Headers([["cookie", "openducktor_web_session=wrong"]]),
      }),
    );
    expect(previewInvalid.status).toBe(403);
    expect(await previewInvalid.json()).toEqual({
      error: "Invalid OpenDucktor web host app token.",
      message: "Invalid OpenDucktor web host app token.",
    });
  });

  test("serves task assets only through the authenticated exact-context route", async () => {
    const context = {
      workspaceId: "9f66372b-e956-47f4-af2f-77e0df2ad4e1",
      taskId: "task-1",
      scope: "description",
      assetId: "550e8400-e29b-41d4-a716-446655440000",
    };
    let readInput: unknown;
    const taskAssetReadService: TaskAssetReadService = {
      read: (input) => {
        readInput = input;
        return Effect.succeed({
          bytes: new Uint8Array([1, 2, 3]),
          mediaType: "image/png",
          headers: {
            "Cache-Control": "private, no-store",
            "Content-Disposition": 'inline; filename="diagram.png"',
            "Content-Type": "image/png",
            "X-Content-Type-Options": "nosniff",
          },
        });
      },
      readBatch: () => Effect.succeed({ kind: "missing", assetIds: [] }),
    };
    const url = `http://127.0.0.1/task-assets/${context.workspaceId}/${context.taskId}/${context.scope}/${context.assetId}`;

    const unauthorized = await handleTestRequest(new Request(url), {
      taskAssetReadService,
    });
    expect(unauthorized.status).toBe(401);
    expect(readInput).toBeUndefined();

    const response = await handleTestRequest(
      new TestServerRequest(url, {
        headers: new Headers([["cookie", `openducktor_web_session=${APP_TOKEN}`]]),
      }),
      { taskAssetReadService },
    );

    expect(response.status).toBe(200);
    expect(readInput).toEqual(context);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  test("returns 404 when an authenticated task asset relation is missing", async () => {
    const url =
      "http://127.0.0.1/task-assets/9f66372b-e956-47f4-af2f-77e0df2ad4e1/task-1/description/550e8400-e29b-41d4-a716-446655440000";
    const response = await handleTestRequest(
      new TestServerRequest(url, {
        headers: new Headers([["cookie", `openducktor_web_session=${APP_TOKEN}`]]),
      }),
    );

    expect(response.status).toBe(404);
  });

  test("marks shutdown as started before deferred host teardown runs", async () => {
    let shutdownStarted = false;
    let stopCalls = 0;

    const response = await handleTestRequest(
      new Request("http://127.0.0.1/shutdown", {
        method: "POST",
        headers: { "x-openducktor-control-token": CONTROL_TOKEN },
      }),
      {
        beginShutdown: () => {
          shutdownStarted = true;
        },
        stop: async () => {
          stopCalls += 1;
        },
      },
    );

    expect(response.status).toBe(202);
    expect(shutdownStarted).toBe(true);
    expect(stopCalls).toBe(0);
  });

  test("keeps the backend server alive until host disposal finishes", async () => {
    const calls: string[] = [];
    let releaseDispose: () => void = () => {};
    const disposeReleased = new Promise<void>((resolve) => {
      releaseDispose = resolve;
    });
    let disposeStarted: () => void = () => {};
    const disposeStartedPromise = new Promise<void>((resolve) => {
      disposeStarted = resolve;
    });

    const stopPromise = stopHostBackend({
      disposeHost: () =>
        Effect.promise(async () => {
          calls.push("dispose-started");
          disposeStarted();
          await disposeReleased;
          calls.push("dispose-finished");
        }),
      resolveExited: (exitCode) => {
        calls.push(`exited-${exitCode}`);
      },
      logger: testLogger,
      stopServer: () => {
        calls.push("server-stopped");
      },
    });

    await disposeStartedPromise;
    expect(calls).toEqual(["dispose-started"]);

    releaseDispose();
    await stopPromise;
    expect(calls).toEqual(["dispose-started", "dispose-finished", "server-stopped", "exited-0"]);
  });
});
