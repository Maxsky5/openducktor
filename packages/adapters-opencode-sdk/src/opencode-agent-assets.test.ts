import { describe, expect, test } from "bun:test";
import type { OpenCodeClient, V2Event } from "@opencode/client";
import type { JSONType as JsonValue } from "zod";
import { createOpenCodeAgentAssets } from "./opencode-agent-assets";
import { createOpenCodeRequester } from "./opencode-client";
import { eventChannel, nativeClient, type NativeRequest } from "./opencode-v2.test-support";

const directory = "/repo";

const fixture = (
  handle: (request: NativeRequest) => Response,
  redact?: (text: string) => string,
) => {
  const channel = eventChannel();
  const requests: NativeRequest[] = [];
  const client: OpenCodeClient = nativeClient((request) => {
    requests.push(request);
    return handle(request);
  });
  client.event.subscribe = channel.subscribe;
  const assets = createOpenCodeAgentAssets(
    createOpenCodeRequester(client, redact),
    new AbortController().signal,
  );
  return { assets, channel, requests, handle };
};

const mcpList = (data: ReadonlyArray<Record<string, JsonValue>>) =>
  Response.json({ location: { directory }, data });

let nextEventId = 0;
const base = () => ({ id: `event-${(nextEventId += 1)}`, created: 1 });
const mcpChanged = (): V2Event => ({
  ...base(),
  type: "mcp.status.changed",
  data: { server: "docs" },
});
const integrationUpdated = (): V2Event => ({ ...base(), type: "integration.updated", data: {} });
const credentialSwitched = (
  integrationID: string,
  credentialID: string | null = null,
): V2Event => ({
  ...base(),
  type: "credential.switched",
  data: { integrationID, credentialID },
});

describe("OpenCode agent assets", () => {
  test("lists the config documents and folders in load order", async () => {
    const { assets, requests } = fixture(() =>
      Response.json([
        {
          type: "document",
          path: "/Library/Application Support/opencode/opencode.json",
          info: {
            mcp: {
              servers: {
                docs: {
                  type: "remote",
                  url: "https://a",
                  disabled: true,
                  headers: { Authorization: "Bearer secret" },
                },
              },
            },
            policies: [{ action: "skill.use", resource: "b", effect: "allow" }],
            experimental: { policies: [{ action: "skill.use", resource: "a", effect: "deny" }] },
          },
        },
        { type: "directory", path: "/repo/.opencode" },
        { type: "document", path: "/repo/opencode.json", info: {} },
      ]),
    );

    expect(await assets.listConfigSources(directory)).toEqual([
      {
        kind: "document",
        path: "/Library/Application Support/opencode/opencode.json",
        servers: [{ name: "docs", disabled: true }],
        policies: [
          { action: "skill.use", resource: "a", effect: "deny" },
          { action: "skill.use", resource: "b", effect: "allow" },
        ],
      },
      { kind: "directory", path: "/repo/.opencode" },
      { kind: "document", path: "/repo/opencode.json", servers: [], policies: [] },
    ]);
    expect(requests.map(({ url }) => url.pathname)).toEqual(["/api/config"]);
  });

  test("reads MCP servers again after each status change until none is pending", async () => {
    let reads = 0;
    const { assets, channel } = fixture(({ url }) => {
      if (url.pathname !== "/api/mcp") throw new Error(`Unexpected ${url.pathname}`);
      reads += 1;
      return mcpList(
        reads === 1
          ? [{ name: "docs", status: { status: "pending" } }]
          : [{ name: "docs", status: { status: "connected" }, integrationID: "mcp:docs" }],
      );
    });

    const read = assets.readMcpServers(directory, Date.now() + 5_000);
    await Bun.sleep(5);
    channel.push(mcpChanged());

    expect(await read).toEqual([
      { name: "docs", status: { status: "connected" }, integrationId: "mcp:docs" },
    ]);
    expect(reads).toBe(2);
  });

  test("returns pending servers when the deadline passes", async () => {
    const { assets } = fixture(() => mcpList([{ name: "docs", status: { status: "pending" } }]));

    const servers = await assets.readMcpServers(directory, Date.now() + 20);

    expect(servers).toEqual([{ name: "docs", status: { status: "pending" }, integrationId: null }]);
  });

  const signInFixture = (
    mode: "auto" | "code",
    status: { status: "pending" } | { status: "failed"; message: string },
  ) =>
    fixture(({ url, method }) => {
      if (url.pathname === "/api/mcp")
        return mcpList([
          {
            name: "docs",
            status: { status: "needs_auth", error: "Sign in" },
            integrationID: "mcp:docs",
          },
        ]);
      if (url.pathname === "/api/integration")
        return Response.json({
          location: { directory },
          data: [
            {
              id: "mcp:docs",
              name: "docs",
              methods: [{ id: "oauth", type: "oauth", label: "Sign in" }],
              connections: [],
            },
          ],
        });
      const time = { created: Date.now(), expires: Date.now() + 5_000 };
      if (url.pathname === "/api/integration/mcp%3Adocs/connect/oauth" && method === "POST")
        return Response.json({
          location: { directory },
          data: {
            attemptID: "attempt-1",
            url: "https://auth.test/docs",
            instructions: "",
            mode,
            time,
          },
        });
      if (
        url.pathname === "/api/integration/mcp%3Adocs/connect/oauth/attempt-1" &&
        method === "GET"
      )
        return Response.json({ location: { directory }, data: { ...status, time } });
      if (url.pathname === "/api/integration/mcp%3Adocs/connect/oauth/attempt-1")
        return new Response(null, { status: 204 });
      throw new Error(`Unexpected ${method} ${url.pathname}`);
    });

  test("settles a sign-in only when the attempt status is complete", async () => {
    const pending = signInFixture("auto", { status: "pending" });
    const attempt = { complete: false };
    const { assets, channel } = fixture((request) => {
      if (request.url.pathname.endsWith("/attempt-1") && request.method === "GET") {
        const time = { created: Date.now(), expires: Date.now() + 5_000 };
        const status = attempt.complete ? "complete" : "pending";
        return Response.json({ location: { directory }, data: { status, time } });
      }
      return pending.handle(request);
    });

    const started = await assets.startMcpSignIn(directory, "docs");
    channel.push(integrationUpdated());
    channel.push(credentialSwitched("mcp:docs", null));
    const settled = await Promise.race([started.completion, Bun.sleep(30).then(() => "waiting")]);
    expect(settled).toBe("waiting");
    attempt.complete = true;

    expect(started.authorizationUrl).toBe("https://auth.test/docs");
    expect(await started.completion).toEqual({ outcome: "completed" });
  });

  test("ends a sign-in at the attempt deadline when a status read stalls", async () => {
    const pending = signInFixture("auto", { status: "pending" });
    const { assets } = fixture((request) => {
      const time = { created: Date.now(), expires: Date.now() + 50 };
      if (request.url.pathname === "/api/integration/mcp%3Adocs/connect/oauth") {
        return Response.json({
          location: { directory },
          data: {
            attemptID: "attempt-1",
            url: "https://auth.test/docs",
            instructions: "",
            mode: "auto",
            time,
          },
        });
      }
      if (request.url.pathname.endsWith("/attempt-1") && request.method === "GET") {
        return new Promise<Response>((resolve, reject) => {
          request.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          setTimeout(
            () =>
              resolve(
                Response.json({ location: { directory }, data: { status: "complete", time } }),
              ),
            300,
          );
        });
      }
      return pending.handle(request);
    });

    const started = await assets.startMcpSignIn(directory, "docs");
    const settled = await Promise.race([started.completion, Bun.sleep(250).then(() => "late")]);

    expect(settled).toEqual({ outcome: "failed", message: "The sign-in expired. Sign in again." });
  });

  test("reports the failure that the attempt status gives", async () => {
    const { assets, channel } = signInFixture("auto", { status: "failed", message: "Denied" });

    const started = await assets.startMcpSignIn(directory, "docs");
    channel.push(integrationUpdated());

    expect(await started.completion).toEqual({
      outcome: "failed",
      message: "The sign-in was cancelled or denied. Sign in again.",
    });
  });

  test("refuses a sign-in that needs a pasted code", async () => {
    const { assets } = signInFixture("code", { status: "pending" });

    let message = "";
    await assets.startMcpSignIn(directory, "docs").catch((cause: Error) => {
      message = cause.message;
    });

    expect(message).toContain("opencode mcp auth docs");
  });

  test("withholds the native error text when the sign-in cannot start", async () => {
    const pending = signInFixture("auto", { status: "pending" });
    const { assets } = fixture((request) =>
      request.url.pathname === "/api/integration/mcp%3Adocs/connect/oauth"
        ? Response.json({ message: "invalid_client: secret sk-qa-123" }, { status: 400 })
        : pending.handle(request),
    );

    let message = "";
    await assets.startMcpSignIn(directory, "docs").catch((cause: Error) => {
      message = cause.message;
    });

    expect(message).toContain("could not start the sign-in for docs");
    expect(message).not.toContain("sk-qa-123");
  });

  test("redacts profile secrets from failed asset requests through its bound requester", async () => {
    const secret = "asset-secret-token-77";
    const { assets } = fixture(
      () => {
        throw new Error(`Config read failed with ${secret}`);
      },
      (text) => text.replaceAll(secret, "[REDACTED]"),
    );

    let message = "";
    await assets.listConfigSources(directory).catch((cause: Error) => {
      message = cause.message;
    });

    expect(message).toContain("[REDACTED]");
    expect(message).not.toContain(secret);
  });
});
