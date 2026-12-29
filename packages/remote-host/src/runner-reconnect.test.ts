import { afterEach, expect, test } from "bun:test";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Effect } from "effect";
import { createRunnerConnector } from "./runner-connector";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});
const serverId = crypto.randomUUID();
const secret = Buffer.alloc(32, 7).toString("base64url");

/** Answers discovery and the runner route with fixed statuses. A null discovery status succeeds. */
const connectTo = async (discovery: number | null, link = 404) => {
  const proofs: string[] = [];
  const server = createServer((request, response) => {
    if (request.headers.authorization) proofs.push(request.url!);
    response.setHeader("connection", "close");
    response.setHeader("location", "/elsewhere");
    if (request.url === "/runner/link" || request.url === "/runner/register") {
      response.statusCode = link;
      return response.end();
    }
    response.statusCode = discovery ?? 200;
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        serverId,
        shell: "web",
        appVersion: "1.0.0",
        hostInstanceId: "host",
        hostId: serverId,
        accessPolicy: "pairing",
        protocols: [{ version: 25, capabilities: [] }],
      }),
    );
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  // SAFETY: a listening TCP server has a bound address and port.
  const { port } = server.address() as AddressInfo;
  const connector = createRunnerConnector(() => {});
  const endpoint = { serverUrl: `http://127.0.0.1:${port}`, allowHttp: false };
  return { connector, endpoint, proofs };
};

test.each([401, 503])(
  "a registered runner waits for a server whose discovery answers %d, without sending its credential",
  async (status) => {
    const { connector, endpoint, proofs } = await connectTo(status);
    const failure = await Effect.runPromise(
      Effect.flip(connector.connect({ ...endpoint, serverId }, secret)),
    );
    expect(failure.retryable).toBe(true);
    expect(proofs).toEqual([]);
  },
);

test.each([
  [401, false],
  [403, false],
  [302, false],
  [404, true],
  [503, true],
])("a link answer of %d gives retryable %p", async (status, retryable) => {
  const { connector, endpoint, proofs } = await connectTo(null, status);
  const failure = await Effect.runPromise(
    Effect.flip(connector.connect({ ...endpoint, serverId }, secret)),
  );
  expect(failure.retryable).toBe(retryable);
  expect(proofs).toEqual(["/runner/link"]);
});

test("discovery stops on a redirect or on another server", async () => {
  const redirect = await connectTo(302);
  const redirected = await Effect.runPromise(
    Effect.flip(redirect.connector.connect({ ...redirect.endpoint, serverId }, secret)),
  );
  expect(redirected).toMatchObject({ retryable: false });
  expect(redirected.message).toContain("redirects");

  const other = await connectTo(null);
  const mismatch = await Effect.runPromise(
    Effect.flip(
      other.connector.connect({ ...other.endpoint, serverId: crypto.randomUUID() }, secret),
    ),
  );
  expect(mismatch).toMatchObject({ retryable: false });
  expect(other.proofs).toEqual([]);
});

test("registration stays strict and spends its token once", async () => {
  const { connector, endpoint, proofs } = await connectTo(null, 403);
  const failure = await Effect.runPromise(
    Effect.flip(
      connector.redeem(endpoint, secret, {
        serverId,
        runnerId: crypto.randomUUID(),
        displayName: "Laptop",
        platform: "linux",
        appVersion: "1.0.0",
      }),
    ),
  );
  expect(failure).toMatchObject({ retryable: false });
  expect(failure.message).toContain("Registration refused");
  expect(proofs).toEqual(["/runner/register"]);
});
