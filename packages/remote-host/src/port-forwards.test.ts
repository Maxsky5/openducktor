import { portConnection } from "./forward-connection";
import { expect, test } from "bun:test";
import { get } from "node:http";
import { connect } from "node:net";
import { Effect } from "effect";
import { createPortForwards } from "./port-forwards";

function read(url: URL, host = url.host) {
  return new Promise<{ status: number | undefined; text: string; location: string | undefined }>(
    (resolve, reject) => {
      get(
        {
          host: "127.0.0.1",
          port: url.port,
          path: url.pathname,
          headers: {
            host,
            origin: url.origin,
            cookie: "openducktor_web_session=secret; theme=dark",
            "x-openducktor-app-token": "secret",
          },
        },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            text += chunk;
          });
          res.on("end", () =>
            resolve({ status: res.statusCode, text, location: res.headers.location }),
          );
          res.on("error", reject);
        },
      ).on("error", reject);
    },
  );
}

test("a forward binds a workspace to one runner port and strips shell credentials", async () => {
  const input = {
    serverId: "local",
    runnerId: crypto.randomUUID(),
    runnerName: "Builder",
    workspaceId: "first",
    url: "http://localhost:3000/page",
  };
  const requests: string[] = [];
  let reply = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok";
  const owner = createPortForwards((id, resource, transfer) =>
    Effect.promise(async (signal) => {
      expect(id).toBe(input.runnerId);
      expect(resource).toEqual({ purpose: "port", host: "localhost", port: 3000 });
      const response = Promise.withResolvers<Buffer>();
      let sent = false;
      await transfer(
        {
          write: async (bytes) => {
            requests.push(Buffer.from(bytes).toString());
            response.resolve(Buffer.from(reply));
          },
          read: async () => {
            if (sent) return null;
            sent = true;
            return response.promise;
          },
          reset() {},
          end() {},
        },
        signal,
      );
    }),
  );
  try {
    const open = async (workspaceId: string) =>
      new URL((await owner.command({ type: "open", input: { ...input, workspaceId } }))!.url);
    const url = await open("first");
    expect(url.hostname.endsWith(".localhost")).toBe(true);
    expect((await open("first")).origin).toBe(url.origin);
    expect((await open("second")).origin).not.toBe(url.origin);
    expect((await read(url, "localhost")).status).toBe(421);
    expect(requests).toHaveLength(0);
    expect(await read(url)).toMatchObject({ status: 200, text: "ok" });
    expect(requests[0]).toContain("GET /page");
    expect(requests[0]).toContain("http://localhost:3000");
    expect(requests[0]).toContain("theme=dark");
    expect(requests[0]).not.toContain("secret");
    reply = "HTTP/1.1 302 Found\r\nLocation: /next\r\nContent-Length: 0\r\n\r\n";
    expect((await read(url)).location).toBe(url.origin + "/next");
    reply = reply.replace("/next", "http://localhost:4000/");
    expect((await read(url)).status).toBe(502);
    await owner.command({ type: "forget", runnerId: input.runnerId, serverId: "local" });
    expect((await read(url)).status).toBe(421);
  } finally {
    owner.close();
  }
});

test("leaving a pending WebSocket upgrade releases its runner stream", async () => {
  const received = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const owner = createPortForwards((_id, _resource, transfer) =>
    Effect.promise(async (signal) => {
      signal.addEventListener("abort", () => stopped.resolve());
      await transfer(
        {
          async write() {
            received.resolve();
          },
          async read() {
            await stopped.promise;
            return null;
          },
          end() {},
          reset() {},
        },
        signal,
      );
    }),
  );
  const input = {
    serverId: "local",
    runnerId: crypto.randomUUID(),
    runnerName: "Builder",
    workspaceId: "first",
    url: "http://localhost:3000/",
  };
  const url = new URL((await owner.command({ type: "open", input }))!.url);
  const socket = connect(Number(url.port), "127.0.0.1");
  try {
    socket.write(
      `GET /hmr HTTP/1.1\r\nHost: ${url.host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
    );
    await received.promise;
    socket.end();
    await stopped.promise;
  } finally {
    socket.destroy();
    owner.close();
  }
});

test("cancelling a port before its first credit settles the pending write", async () => {
  const tunnel = portConnection(
    crypto.randomUUID(),
    { purpose: "port", host: "localhost", port: 3000 },
    {
      endpoint: "http://127.0.0.1:3000",
      connectionId: crypto.randomUUID(),
      connectionToken: "a".repeat(43),
    },
    () => {
      throw new Error("Expected a remote connection");
    },
  );
  const written = Promise.withResolvers<Error | null | undefined>();
  tunnel.write(Buffer.from("GET / HTTP/1.1\r\n\r\n"), written.resolve);
  tunnel.destroy();
  expect(await written.promise).toBeInstanceOf(Error);
});

test("an early HTTP response does not finish the exchange during an upload", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<boolean>();
  let writing = false;
  const tunnel = portConnection(
    crypto.randomUUID(),
    { purpose: "port", host: "localhost", port: 3000 },
    null,
    (_id, _resource, transfer) =>
      Effect.promise(async (signal) => {
        await transfer(
          {
            async write() {
              writing = true;
              started.resolve();
              await release.promise;
              writing = false;
            },
            async read() {
              await started.promise;
              return null;
            },
            end() {},
            reset() {},
          },
          signal,
        );
        finished.resolve(writing);
      }),
  );
  const ended = Promise.withResolvers<void>();
  tunnel.once("end", ended.resolve);
  tunnel.resume();
  tunnel.write(Buffer.from("request"));
  await ended.promise;
  release.resolve();
  expect(await finished.promise).toBeFalse();
  tunnel.destroy();
});
