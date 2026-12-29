import { describe, expect, test } from "bun:test";
import {
  REMOTE_CONNECTION_HEADER,
  REMOTE_SOCKET_CONNECTION_PREFIX,
  REMOTE_SOCKET_AUTHORIZATION_PREFIX,
  HOST_CHANNEL_SUBPROTOCOL,
  TERMINAL_PROTOCOL_SUBPROTOCOL,
} from "@openducktor/contracts";
import { RemoteConnectionError } from "@openducktor/host-client/remote";
import {
  RecordingClientSocket,
  rejection,
} from "@openducktor/host-client/remote/test-support/host-channel";
import type { NativeHttpHead, OpenDucktorNetworkModule } from "../../modules/openducktor-network";
import { createNativeRemoteTransport } from "./native-remote-transport";

type Deferred<T> = { resolve: (value: T) => void; reject: (cause: Error) => void };
type StartCall = Deferred<NativeHttpHead> & {
  requestId: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
};
type ReadCall = Deferred<Uint8Array | null> & { requestId: string };

class FakeNetwork implements OpenDucktorNetworkModule {
  readonly starts: StartCall[] = [];
  readonly reads: ReadCall[] = [];
  readonly canceled: string[] = [];

  start(
    requestId: string,
    method: "GET" | "POST" | "DELETE",
    url: string,
    headers: Record<string, string>,
    body: string | null,
  ): Promise<NativeHttpHead> {
    return new Promise((resolve, reject) => {
      this.starts.push({ requestId, method, url, headers, body, resolve, reject });
    });
  }

  read(requestId: string): Promise<Uint8Array | null> {
    return new Promise((resolve, reject) => {
      this.reads.push({ requestId, resolve, reject });
    });
  }

  cancel(requestId: string): void {
    this.canceled.push(requestId);
  }
}

class FakeSocket extends RecordingClientSocket {
  constructor(
    readonly url: string,
    protocols: string[],
    readonly options: { headers: Record<string, string> },
  ) {
    super(protocols);
  }
}

const nativeError = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code });

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const setup = () => {
  const network = new FakeNetwork();
  const sockets: FakeSocket[] = [];
  let nextId = 0;
  const transport = createNativeRemoteTransport({
    network,
    createWebSocket: (url, protocols, options) => {
      const socket = new FakeSocket(url, protocols, options);
      sockets.push(socket);
      return socket;
    },
    createRequestId: () => `request-${++nextId}`,
  });
  return { network, sockets, transport };
};

const startedRequest = async (
  head: NativeHttpHead = { status: 200, headers: { "content-type": "application/octet-stream" } },
) => {
  const context = setup();
  const controller = new AbortController();
  const pending = context.transport.request(
    "GET",
    "https://host.test/task-assets/asset",
    {},
    controller.signal,
  );
  context.network.starts[0]?.resolve(head);
  const response = await pending;
  return { ...context, controller, response };
};

describe("createNativeRemoteTransport request", () => {
  test("passes the exact request to the network module", async () => {
    const { network, transport } = setup();
    const headers = { "content-type": "application/json", [REMOTE_CONNECTION_HEADER]: "id-1" };
    void transport.request(
      "POST",
      "https://host.test/invoke/a",
      headers,
      new AbortController().signal,
      "{}",
    );
    void transport.request(
      "DELETE",
      "https://host.test/connections/current",
      {},
      new AbortController().signal,
    );

    expect(
      network.starts.map(({ requestId, method, url, headers: sent, body }) => ({
        requestId,
        method,
        url,
        headers: sent,
        body,
      })),
    ).toEqual([
      {
        requestId: "request-1",
        method: "POST",
        url: "https://host.test/invoke/a",
        headers,
        body: "{}",
      },
      {
        requestId: "request-2",
        method: "DELETE",
        url: "https://host.test/connections/current",
        headers: {},
        body: null,
      },
    ]);
  });

  test("streams chunks in order and reads only when the consumer pulls", async () => {
    const { network, response } = await startedRequest();
    const iterator = response.body[Symbol.asyncIterator]();
    expect(network.reads).toHaveLength(0);

    const first = iterator.next();
    expect(network.reads).toHaveLength(1);
    network.reads[0]?.resolve(new Uint8Array([1, 2]));
    expect(await first).toEqual({ done: false, value: new Uint8Array([1, 2]) });
    await settle();
    expect(network.reads).toHaveLength(1);

    const second = iterator.next();
    network.reads[1]?.resolve(new Uint8Array([3]));
    expect(await second).toEqual({ done: false, value: new Uint8Array([3]) });

    const end = iterator.next();
    network.reads[2]?.resolve(null);
    expect(await end).toEqual({ done: true, value: undefined });
    expect(await iterator.next()).toEqual({ done: true, value: undefined });
    expect(network.reads).toHaveLength(3);
    expect(network.canceled).toEqual([]);
  });

  test("returns the response head as received, including a redirect", async () => {
    const { response } = await startedRequest({
      status: 302,
      headers: { location: "https://other.test/" },
    });

    expect(response.status).toBe(302);
    expect(response.headers).toEqual({ location: "https://other.test/" });
  });

  test("an early iterator return cancels the native request", async () => {
    const { network, response } = await startedRequest();
    const iterator = response.body[Symbol.asyncIterator]();
    const first = iterator.next();
    network.reads[0]?.resolve(new Uint8Array([1]));
    await first;

    expect(await iterator.return?.()).toEqual({ done: true, value: undefined });
    expect(network.canceled).toEqual(["request-1"]);
    expect(await iterator.next()).toEqual({ done: true, value: undefined });
    expect(network.reads).toHaveLength(1);
  });

  test("an already aborted signal starts no native request", async () => {
    const { network, transport } = setup();
    const reason = new Error("stopped");

    expect(
      await rejection(
        transport.request("GET", "https://host.test/", {}, AbortSignal.abort(reason)),
      ),
    ).toBe(reason);
    expect(network.starts).toHaveLength(0);
  });

  test("an abort before the head cancels the request and rejects with the abort reason", async () => {
    const { network, transport } = setup();
    const controller = new AbortController();
    const reason = new Error("stopped");
    const pending = transport.request(
      "GET",
      "https://host.test/task-assets/asset",
      {},
      controller.signal,
    );

    controller.abort(reason);
    network.starts[0]?.reject(nativeError("ERR_ODT_CANCELED", "cancelled"));

    expect(await rejection(pending)).toBe(reason);
    expect(network.canceled).toEqual(["request-1"]);
  });

  test("an abort after the head cancels a pending read and rejects with the abort reason", async () => {
    const { controller, network, response } = await startedRequest();
    const iterator = response.body[Symbol.asyncIterator]();
    const reason = new Error("stopped");
    const pending = iterator.next();

    controller.abort(reason);
    network.reads[0]?.reject(nativeError("ERR_ODT_CANCELED", "cancelled"));

    expect(await rejection(pending)).toBe(reason);
    expect(network.canceled).toEqual(["request-1"]);
    expect(await rejection(iterator.next())).toBe(reason);
  });

  test.each([
    ["ERR_ODT_NETWORK", /does not answer/, { code: "unavailable", transportCause: "network" }],
    ["ERR_ODT_TIMEOUT", /too long/, { code: "unavailable", transportCause: "timeout" }],
    ["ERR_ODT_TLS", /certificate/, { code: "transport_failure", transportCause: "tls" }],
    [
      "ERR_ODT_LOCAL_NETWORK_DENIED",
      /Local Network/,
      { code: "unavailable", transportCause: "network" },
    ],
    ["ERR_ODT_CANCELED", /stopped/, { code: "transport_failure" }],
  ])("maps a %s start rejection to a remote failure", async (code, message, failure) => {
    const { network, transport } = setup();
    const pending = transport.request(
      "GET",
      "https://host.test/",
      {},
      new AbortController().signal,
    );
    network.starts[0]?.reject(nativeError(code, "offline"));

    const error = await rejection(pending);
    expect(error).toBeInstanceOf(RemoteConnectionError);
    expect(error).toMatchObject({ failure });
    expect(error.message).toMatch(message);
  });

  test("maps a read rejection and releases the native request", async () => {
    const { network, response } = await startedRequest();
    const iterator = response.body[Symbol.asyncIterator]();
    const pending = iterator.next();
    network.reads[0]?.reject(nativeError("ERR_ODT_NETWORK", "connection lost"));

    expect(await rejection(pending)).toMatchObject({
      failure: { code: "unavailable", transportCause: "network" },
    });
    expect(network.canceled).toEqual(["request-1"]);
    expect(await iterator.next()).toEqual({ done: true, value: undefined });
  });

  test("passes through a rejection that does not come from the network module", async () => {
    const { network, transport } = setup();
    const failure = new Error("Argument conversion failed.");
    const pending = transport.request(
      "GET",
      "https://host.test/",
      {},
      new AbortController().signal,
    );
    network.starts[0]?.reject(failure);

    expect(await rejection(pending)).toBe(failure);
  });
});

describe("createNativeRemoteTransport openSocket", () => {
  test.each([
    ["terminal", TERMINAL_PROTOCOL_SUBPROTOCOL],
    ["channel", HOST_CHANNEL_SUBPROTOCOL],
  ])(
    "opens the %s socket with the subprotocols and the connection header",
    async (path, protocol) => {
      const { sockets, transport } = setup();
      const headers = {
        [REMOTE_CONNECTION_HEADER]: "connection-1",
        authorization: `Bearer ${"c".repeat(43)}`,
      };
      const pending = transport.openSocket(
        `wss://host.test/${path}`,
        protocol,
        headers,
        new AbortController().signal,
        () => {},
        () => {},
      );
      const socket = sockets[0];

      expect(socket?.url).toBe(`wss://host.test/${path}`);
      expect(socket?.protocols).toEqual([
        protocol,
        `${REMOTE_SOCKET_CONNECTION_PREFIX}connection-1`,
        `${REMOTE_SOCKET_AUTHORIZATION_PREFIX}${"c".repeat(43)}`,
      ]);
      expect(socket?.options).toEqual({ headers });

      socket?.open(protocol);
      const connection = await pending;
      await connection.send(new Uint8Array([1, 2, 3]));
      expect(socket?.sent).toEqual([new Uint8Array([1, 2, 3])]);
    },
  );
});
