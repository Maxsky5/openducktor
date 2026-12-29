import { createSqliteRuntimeProfileSessions } from "../../host/src/adapters/sqlite/sqlite-runtime-profile-sessions";
import { mkdir, writeFile, stat } from "node:fs/promises";
import { createSqliteRunnerStoreManager } from "../../host/src/adapters/sqlite/runner-store/sqlite-runner-store-manager";
import { createSqliteJournalStore } from "../../host/src/adapters/sqlite/runner-store/sqlite-journal-store";
import { createSqliteHostDatabaseManager } from "../../host/src/adapters/sqlite/sqlite-task-repository-context";
import { withRunner } from "../../host/src/ports/runner-registry-port";
import { builtinTaskWorkflows } from "../../host/src/test-support/task-workflows";
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Effect, Fiber } from "effect";
import {
  encodeHostChannelFrame,
  LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE,
  type MachineEdits,
  type RunnersListResult,
} from "@openducktor/contracts";
import { RUNNER_STREAM_LIMIT } from "@openducktor/contracts/runner-link";
import { type LinkTransportEnd, runServerOwnerCommand } from "@openducktor/host";
import { createRunnerConnector } from "./runner-connector";
import { MAX_NEGOTIATION_BYTES } from "./limited-json";
import {
  attachFolder,
  createCheckout,
  createRunnerFixture,
  refusal,
  register,
} from "./runner-network.test-support";
import { createSocketLink } from "./runner-socket";

const run = Effect.runPromise;

test("a failed runner send detaches the link before the socket close event", () => {
  const closed: unknown[] = [];
  let sent = -1;
  const link = createSocketLink({
    send: () => sent,
    close: () => {},
    bufferedAmount: () => 0,
  });
  link.transport.open({
    onClose: (cause) => closed.push(cause),
    onFrame: () => {},
    onDrain: () => {},
  });
  expect(link.transport.send(new Uint8Array([1]))).toBe(true);
  expect(closed).toHaveLength(0);
  sent = 0;
  expect(link.transport.send(new Uint8Array([2]))).toBe(false);
  expect(link.transport.isClosed()).toBe(true);
  expect(closed).toHaveLength(1);
  link.disconnected(new Error("Socket closed"));
  expect(closed).toHaveLength(1);
});

// Each test with a time limit migrates the stores of a real server and of up to two runners, and
// connects them over WebSocket. Some tests also create Git checkouts or wait for a reconnect.
test("pending registration changes advance the runner stream without publishing the token", async () => {
  const { server } = await createRunnerFixture();
  const updates: RunnersListResult[] = [];
  const unsubscribe = server.runners.subscribe((snapshot) => updates.push(snapshot));
  try {
    const { api } = server.runners;
    const before = await run(api.list());
    const issued = await run(api.issueToken());
    expect(updates).toEqual([{ ...before, revision: before.revision + 1 }]);
    expect(await run(api.listTokens())).toEqual([
      { tokenId: issued.tokenId, targetRunnerId: null, expiresAtMs: issued.expiresAtMs },
    ]);
    await run(api.revokeToken(issued.tokenId));
    expect(updates.at(-1)).toEqual({ ...before, revision: before.revision + 2 });
    expect(await run(api.listTokens())).toEqual([]);
  } finally {
    unsubscribe();
  }
}, 10000);

test("runner routes require their own proofs behind a proxy", async () => {
  const { server, configuration } = await createRunnerFixture();
  const headers = {
    "x-forwarded-for": "127.0.0.1",
    forwarded: "for=127.0.0.1;proto=https",
    "x-real-ip": "::1",
  };
  const endpoint = configuration.publicEndpoint;
  const issued = await run(server.runners.api.issueToken());
  const body = JSON.stringify({
    runnerId: crypto.randomUUID(),
    serverId: server.runnerNetwork.serverId,
    displayName: "Laptop",
    platform: "linux",
    appVersion: "test",
  });
  const registration = await fetch(endpoint + "/runner/register", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body,
  });
  expect(registration.status).toBe(401);
  const link = await fetch(endpoint + "/runner/link", {
    headers: { ...headers, authorization: "Bearer " + issued.token, upgrade: "websocket" },
  });
  expect(link.status).toBe(401);
  expect((await run(server.runners.api.list())).runners).toEqual([]);
}, 5000);

test("a remote runner cannot publish server events or fail the host process", async () => {
  const { server, connector, connect, takeFailure } = await createRunnerFixture();
  const socket = Promise.withResolvers<LinkTransportEnd>();
  const openLink = connector.connect;
  connector.connect = (...args) =>
    openLink(...args).pipe(Effect.tap((link) => Effect.sync(() => socket.resolve(link))));
  const { runnerId } = await connect("untrusted");
  const payload = await run(server.runners.api.list());
  (await socket.promise).send(
    encodeHostChannelFrame(
      { type: "host_event" },
      JSON.stringify({ channel: "openducktor://runners-changed", payload }),
    ),
  );
  const failure = await takeFailure();
  expect(String(failure.cause)).toContain("cannot publish a server event");
  expect(failure.source).toBe("remote");
  expect(process.platform).toBe(await run(server.dispatch("system_get_platform", { runnerId })));
}, 5000);

// The real runner opens a WebSocket and waits at the recovery barrier before the test releases it.
test("automation can use only its own connection after recovery completes", async () => {
  const { server, launch, wait } = await createRunnerFixture();
  const { runners } = server;
  const attached = Promise.withResolvers<Parameters<typeof runners.awaitOnline>[0]>();
  const resume = Promise.withResolvers<void>();
  const attach = runners.attach;
  runners.attach = (connection, metadata) =>
    attach(connection, metadata).pipe(
      Effect.tap(
        Effect.promise(() => {
          attached.resolve(connection);
          return resume.promise;
        }),
      ),
    );
  try {
    const { runnerId } = await launch("alpha", (await run(runners.api.issueToken())).token);
    const connection = await attached.promise;
    const ready = Effect.runFork(runners.awaitOnline(connection));
    expect(await refusal(runners.registry.resolve({ runnerId }))).toContain("recovering");
    expect(ready.pollUnsafe()).toBeUndefined();
    resume.resolve();
    await wait(runnerId, "online");
    expect(await run(Fiber.join(ready))).toBe(true);
    await run(runners.api.revoke(runnerId));
    expect(await run(runners.awaitOnline(connection))).toBe(false);
  } finally {
    resume.resolve();
  }
}, 5000);

// The runner reconnects over a real socket after its first backoff interval.
test("a gap on an online runner stops pinned work until a new connection recovers", async () => {
  const { server, wait, connector, controller, configuration, enable, connect, takeFailure } =
    await createRunnerFixture();
  const socket = Promise.withResolvers<LinkTransportEnd>();
  const openLink = connector.connect;
  connector.connect = (...args) =>
    openLink(...args).pipe(Effect.tap((link) => Effect.sync(() => socket.resolve(link))));
  const { runnerId } = await connect("alpha");
  const { registry } = server.runners;
  const pinned = await run(registry.resolve({ runnerId }));
  (await socket.promise).send(encodeHostChannelFrame({ type: "journal_frame", cursor: 2 }, "{}"));
  expect((await wait(runnerId, "stalled")).reason).toContain("Missing session fact 1");
  expect(String((await takeFailure()).cause)).toContain("Missing session fact 1");
  expect(await refusal(registry.check(pinned))).toContain("recovering");
  expect(registry.isCurrent(pinned)).toBe(false);
  expect(await run(server.runners.awaitOnline(pinned))).toBe(false);
  await run(server.runners.setStatus(pinned, "online"));
  expect(await refusal(registry.resolve({ runnerId }))).toContain("recovering");
  await run(controller.disable());
  await wait(runnerId, "offline");
  await enable(configuration.listenPort);
  await wait(runnerId, "online");
  expect(process.platform).toBe(await run(server.dispatch("system_get_platform", { runnerId })));
  expect(await refusal(registry.check(pinned))).toContain("offline");
}, 5000);

test("a server with zero runners admits two outbound runners and routes files only to their owner", async () => {
  const { server, root, launch, wait, configuration, credentials, connect } =
    await createRunnerFixture();
  expect((await run(server.runners.api.list())).runners).toEqual([]);
  expect(await run(server.dispatch("workspace_list", {}))).toEqual([]);
  const snapshot = { global: { chat: { autoResumeAfterUsageLimits: true } } };
  expect(
    await run(server.dispatch("workspace_preview_settings_snapshot_runtime", { snapshot })),
  ).toEqual({ impact: null });
  expect(
    await run(server.dispatch("workspace_save_settings_snapshot", { snapshot })),
  ).toMatchObject({ type: "saved" });
  expect(await run(server.dispatch("workspace_get_settings_snapshot", {}))).toMatchObject({
    chat: { autoResumeAfterUsageLimits: true },
  });
  const first = await run(server.runners.api.issueToken());
  expect(first.serverUrl).toEqual(configuration.publicEndpoint);
  const a = await launch("alpha", first.token);
  await wait(a.runnerId, "online");
  const b = await connect("beta");
  expect(credentials.size).toBe(2);
  expect(
    (await run(Effect.flip(server.dispatch("system_list_open_in_tools", { runnerId: a.runnerId }))))
      .message,
  ).toContain("requires the local shell");
  expect(await stat(join(root, "alpha", "database.sqlite")).catch(() => null)).toBeNull();
  const bytes = Buffer.alloc(500_000, 0x71);
  const staged = await run(
    server.dispatch("workspace_stage_local_attachment", {
      runnerId: a.runnerId,
      name: "file.txt",
      base64Data: bytes.toString("base64"),
    }),
  );
  const preview = await run(server.previewAttachment(a.runnerId, staged.path));
  expect(Buffer.from(preview.bytes).equals(bytes)).toBe(true);
  const denied = await run(Effect.flip(server.previewAttachment(b.runnerId, staged.path)));
  expect(denied.message).toContain(LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE);
  await run(server.runners.api.revoke(a.runnerId));
  await wait(a.runnerId, "revoked");
  expect(
    (await run(Effect.flip(server.dispatch("system_get_platform", { runnerId: a.runnerId }))))
      .message,
  ).toContain("revoked");
  expect(process.platform).toBe(
    await run(server.dispatch("system_get_platform", { runnerId: b.runnerId })),
  );
}, 15000);

// The server and the standalone runner migrate separate databases before the token exchange.
test("a chat with more images than the link has transfer slots shows each image", async () => {
  const { root, server, connect } = await createRunnerFixture();
  const { runnerId } = await connect("alpha");
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(100_000, 7)]);
  const files = Array.from({ length: RUNNER_STREAM_LIMIT + 16 }, (_, index) =>
    join(root, `shot-${index}.png`),
  );
  await Promise.all(files.map((file) => writeFile(file, png)));
  const images = await Promise.all(
    files.map((path) => run(server.dispatch("local_image_read", { runnerId, path }))),
  );
  for (const image of images)
    expect(image).toEqual({ mediaType: "image/png", bytesBase64: png.toString("base64") });
}, 10000);

test("registration reports the secure store failure without disclosing the issued credential", async () => {
  const { server, launch, credentials } = await createRunnerFixture();
  let secret = "";
  credentials.set = (_key, value) => {
    secret = value;
    throw new Error(`Check key file permissions to store ${value}.`);
  };
  const { token } = await run(server.runners.api.issueToken());
  const failure = await launch("alpha", token).catch((cause: unknown) => cause);
  expect(secret).toHaveLength(43);
  expect(failure).toMatchObject({
    operation: "runner.saveRegistration",
    message: expect.stringContaining("Check key file permissions"),
    cause: {
      operation: "runner.credential.save",
      cause: { message: expect.stringContaining("Check key file permissions") },
    },
  });
  expect(Bun.inspect(failure)).not.toContain(secret);
  expect(Bun.inspect(failure)).not.toContain(token);
}, 10000);

test("reconnects the same process, then a saved profile, and stops on a refused credential", async () => {
  const { server, launch, wait, controller, enable, configuration } = await createRunnerFixture();
  const registration = await run(server.runners.api.issueToken());
  const runner = await launch("profile", registration.token);
  const { runnerId } = runner;
  const first = await wait(runnerId, "online");
  const conflict = await launch("profile").then(
    () => undefined,
    (error: Error) => error.message,
  );
  expect(conflict).toContain("already running");
  expect((await wait(runnerId, "online")).instanceId).toBe(first.instanceId);
  await run(server.runners.api.rename(runnerId, "VPS"));
  await run(controller.disable());
  await wait(runnerId, "offline");
  expect(await refusal(server.dispatch("system_get_platform", { runnerId }))).toContain("offline");
  await enable(configuration.listenPort);
  const reconnected = await wait(runnerId, "online");
  expect(reconnected.instanceId).toBe(first.instanceId);
  expect(reconnected.displayName).toBe("VPS");
  await run(runner.dispose());
  await wait(runnerId, "offline");
  const next = await launch("profile");
  expect(next.runnerId).toBe(runnerId);
  expect((await wait(runnerId, "online")).instanceId).not.toBe(first.instanceId);
  await run(server.runners.api.revoke(runnerId));
  expect(await refusal(next.stopped)).toContain("credential");
  await run(next.dispose());
  const token = await run(server.runners.api.issueToken(runnerId));
  expect((await launch("profile", token.token)).runnerId).toBe(runnerId);
  expect((await wait(runnerId, "online")).displayName).toBe("VPS");
}, 15000);

test("retries interrupted discovery but refuses invalid server responses", async () => {
  const connector = createRunnerConnector(() => {});
  const server = createServer((request, response) => {
    response.setHeader("content-type", request.url === "/html" ? "text/html" : "application/json");
    response.setHeader("connection", "close");
    if (request.url === "/interrupted") response.setHeader("content-length", 100);
    if (request.url === "/large") response.setHeader("content-length", MAX_NEGOTIATION_BYTES + 1);
    response.end('{"serverId":');
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    // SAFETY: The listening TCP server has a bound address and port.
    const { port } = server.address() as AddressInfo;
    for (const path of ["interrupted", "malformed", "html", "large"]) {
      const endpoint = await run(connector.endpoint(`http://127.0.0.1:${port}/${path}`, false));
      const failure = await run(Effect.flip(connector.discover(endpoint)));
      expect(failure.retryable).toBe(path === "interrupted");
    }
  } finally {
    server.close();
  }
});

test("checks HTTP consent before sending a proof and keeps a proxy path", async () => {
  const warnings: string[] = [];
  const connector = createRunnerConnector((line) => warnings.push(line));
  const url = "http://vpn.example/odt/";
  expect(await refusal(connector.endpoint(url, false))).toContain("--allow-http");
  expect(await run(connector.endpoint(url, true))).toEqual({
    serverUrl: "http://vpn.example/odt",
    allowHttp: true,
  });
  expect(warnings).toHaveLength(1);
  for (const invalid of [
    "https://user:pass@work.test",
    "http://vpn.test/?credential=hidden",
    "ws://work.test",
    "http://0.0.0.0:80",
  ]) {
    expect(await refusal(connector.endpoint(invalid, true))).toContain("HTTPS");
  }
});

test("local commands select one instance and a sibling revokes a link without borrowing it", async () => {
  const { server, start, root, launch, wait, configuration } = await createRunnerFixture();
  const command = (input: Parameters<typeof runServerOwnerCommand>[1], id?: string) =>
    run(runServerOwnerCommand(join(root, "server"), input, id));
  expect(await command({ type: "pair" })).toMatchObject({
    type: "pairing",
    serverUrl: configuration.publicEndpoint,
    code: expect.stringMatching(/^\d{6}$/),
  });
  expect(await command({ type: "stop-pairing" })).toEqual({ type: "done" });
  const sibling = await start();
  const observed: string[] = [];
  const unsubscribe = sibling.runners.subscribe((list) =>
    observed.push(...list.runners.map((row) => row.status)),
  );
  try {
    await expect(command({ type: "pair" })).rejects.toThrow("--instance");
    const result = await command({ type: "token-create" }, server.hostInstanceId);
    if (result.type !== "issued") throw new Error("Expected one token");
    const { runnerId } = await launch("alpha", result.issued.token);
    await wait(runnerId, "online");
    expect(observed).toContain("offline");
    expect(await refusal(sibling.dispatch("system_get_platform", { runnerId }))).toContain(
      "offline",
    );
    await run(sibling.runners.api.revoke(runnerId));
    const [revoked] = (await run(server.runners.api.list())).runners;
    expect(revoked).toMatchObject({ runnerId, status: "revoked", instanceId: null });
    expect(await refusal(server.dispatch("system_get_platform", { runnerId }))).toContain(
      "revoked",
    );
  } finally {
    unsubscribe();
  }
}, 15000);

test("a runner override stays local and a trust decision applies only to the reviewed checkout", async () => {
  const { server, root, connect } = await createRunnerFixture();
  const first = await connect("alpha");
  const other = await connect("beta");
  const { runnerId } = first;
  const folder = async (name: string) => {
    const path = await createCheckout(join(root, name));
    await writeFile(
      join(path, ".openducktor.json"),
      JSON.stringify({
        version: 1,
        environment: { MODE: "shared", FROM_FILE: "yes" },
        beforeWorktreeRemoval: ["echo review"],
      }),
    );
    return path;
  };
  const repoPath = await folder("repo");
  const second = await folder("second");
  const workspaceId = await register(server, runnerId, repoPath);
  const attach = () => run(attachFolder(server, workspaceId, other.runnerId, second));
  await attach();
  const review = (id: string) =>
    run(server.dispatch("workspace_get_shared_repo_settings", { workspaceId, runnerId: id }));
  const a = await review(runnerId);
  expect(a).toMatchObject({
    trust: "untrusted",
    effective: { environment: {}, hooks: { beforeWorktreeRemoval: [] } },
  });
  const trust = {
    workspaceId,
    runnerId,
    expectedRepoPath: repoPath,
    decision: {
      kind: "trust" as const,
      reviewRevision: a.reviewRevision,
      commandsDigest: a.commands.digest,
    },
  };
  await run(server.dispatch("workspace_set_shared_repo_settings_trust", trust));
  expect((await review(runnerId)).effective.environment).toEqual({
    MODE: "shared",
    FROM_FILE: "yes",
  });
  const edit = {
    workspaceId,
    runnerId: other.runnerId,
    expectedRepoPath: second,
    decision: { kind: "decline" as const },
  };
  await run(server.dispatch("workspace_set_shared_repo_settings_trust", edit));
  await attach();
  expect((await review(other.runnerId)).trust).toBe("declined");
  const saveServer = { environment: { MODE: { type: "set", value: "server" } } };
  expect(
    await run(
      server.dispatch("workspace_save_settings_snapshot", {
        snapshot: { workspaces: { [workspaceId]: saveServer } },
      }),
    ),
  ).toMatchObject({ type: "saved" });
  const save = (path: string, overrides: MachineEdits) =>
    server.dispatch("workspace_save_settings_snapshot", {
      targetRunnerId: runnerId,
      snapshot: {
        workspaces: {
          [workspaceId]: { checkout: { runnerId, expectedRepoPath: path, overrides } },
        },
      },
    });
  const override: MachineEdits = {
    environment: { MODE: { type: "set", value: "" } },
    beforeWorktreeRemoval: { type: "set", value: [] },
  };
  const wrongPath = await run(Effect.flip(save(second, override)));
  expect(wrongPath.message).toContain("repository path changed");
  expect(await run(save(repoPath, override))).toMatchObject({ type: "saved" });
  const changed = await review(runnerId);
  expect(changed.effective.environment).toEqual({ MODE: "", FROM_FILE: "yes" });
  expect(changed.effective.hooks.beforeWorktreeRemoval).toEqual([]);
  expect(changed.sources).toContainEqual({
    name: "environment",
    entry: "MODE",
    source: "runner",
  });
  expect((await review(other.runnerId)).effective.environment).toEqual({ MODE: "server" });
  await run(save(repoPath, { environment: { MODE: { type: "clear" } } }));
  expect((await review(runnerId)).effective.environment).toEqual({
    MODE: "server",
    FROM_FILE: "yes",
  });
  await writeFile(
    join(repoPath, ".openducktor.json"),
    JSON.stringify({ version: 1, environment: { FROM_FILE: "changed" } }),
  );
  expect(await review(runnerId)).toMatchObject({
    trust: "commands_changed",
    blocked: { names: ["environment"] },
  });
  expect(
    await refusal(server.dispatch("workspace_set_shared_repo_settings_trust", trust)),
  ).toContain("changed after you reviewed");
}, 15000);

test("usage lists each runner's own sources and discards a reply after disconnect", async () => {
  const { root, server, connect } = await createRunnerFixture();
  const a = await connect("alpha");
  const b = await connect("beta");
  const profile = {
    id: "codex",
    name: "Alpha",
    enabled: true,
    executablePath: join(root, "alpha", "codex"),
  };
  await run(
    server.dispatch("workspace_save_settings_snapshot", {
      targetRunnerId: a.runnerId,
      snapshot: { global: { runtimeProfiles: { update: [profile] } } },
    }),
  );
  expect(await run(server.dispatch("usage_sources_list", { runnerId: a.runnerId }))).toEqual([
    { id: expect.any(String), runtimeKind: "codex", runtimeProfileNames: ["Alpha"] },
  ]);
  expect(await run(server.dispatch("usage_sources_list", { runnerId: b.runnerId }))).toEqual([]);

  const old = await run(server.runners.registry.resolve({ runnerId: b.runnerId }));
  const invoke = old.link.runner.invoke;
  old.link.runner.invoke = (name, args, options) =>
    invoke(name, args, options).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          if (name === "usage.read") old.close();
        }),
      ),
    );
  const result = await run(
    server.dispatch("usage_report_read", { range: { kind: "last_7_days" }, runtime: null }),
  );
  expect(result.contributors).toEqual([a.runnerId]);
  expect(result.missing).toMatchObject([{ runnerId: b.runnerId }]);
  expect(result.incomplete).toBe(true);
}, 10000);

// Both runners start their index workers and parse a real Codex rollout.
test("All time starts at the first request in the history of either runner", async () => {
  const { root, server, connect } = await createRunnerFixture();
  const day = (age: number) => new Date(Date.now() - age * 86_400_000).toISOString();
  const names = ["alpha", "beta"] as const;
  const firsts = { alpha: day(20), beta: day(200) };
  for (const name of names) {
    const { runnerId } = await connect(name);
    const timestamp = firsts[name];
    const usage = { input_tokens: 100, cached_input_tokens: 60, output_tokens: 7 };
    const payloads = [
      [
        "session_meta",
        { id: name, cwd: "/repo", model_provider: "openai", cli_version: "0.160.0" },
      ],
      ["turn_context", { turn_id: "turn", model: "gpt-6.1-sol", cwd: "/repo" }],
      ["token_usage_record", { thread_id: name, session_id: name, response_id: name, usage }],
    ];
    const sessions = join(root, name, ".codex", "sessions");
    await mkdir(sessions, { recursive: true });
    await writeFile(
      join(sessions, `rollout-${name}.jsonl`),
      payloads
        .map(([type, payload]) => JSON.stringify({ timestamp, type, payload }) + "\n")
        .join(""),
    );
    const executablePath = join(root, name, "codex");
    const profile = { id: "codex", name, enabled: true, executablePath };
    await run(
      server.dispatch("workspace_save_settings_snapshot", {
        targetRunnerId: runnerId,
        snapshot: { global: { runtimeProfiles: { update: [profile] } } },
      }),
    );
  }
  const { report, missing } = await run(
    server.dispatch("usage_report_read", { range: { kind: "all_time" }, runtime: null }),
  );
  expect(missing).toEqual([]);
  expect(report?.range.start).toBe(new Date(firsts.beta).toLocaleDateString("sv-SE"));
  expect(report?.granularity).toBe("week");
  expect(report?.totals).toMatchObject({ sessions: 2, tokens: { processed: 214 }, complete: true });
}, 10000);

test("a link loss during the catalog read leaves other checkouts available", async () => {
  const { server, root, connect } = await createRunnerFixture();
  const a = await connect("alpha");
  const b = await connect("beta");
  const repoPath = await createCheckout(join(root, "first"));
  const workspaceId = await register(server, a.runnerId, repoPath);
  await run(attachFolder(server, workspaceId, b.runnerId, repoPath));
  const connection = await run(server.runners.registry.resolve({ runnerId: b.runnerId }));
  const invoke = connection.link.runner.invoke;
  connection.link.runner.invoke = (name, args, options) => {
    if (name === "runnerSettings.readValues") connection.close();
    return invoke(name, args, options);
  };
  const [workspace] = await run(server.dispatch("workspace_list", {}));
  expect(workspace?.checkouts).toContainEqual({ runnerId: b.runnerId, checkout: null });
  expect(
    workspace?.checkouts.find((item) => item.runnerId === a.runnerId)?.checkout?.repoPath,
  ).toBe(repoPath);
}, 10000);

test("an outage keeps both checkouts and replays facts only to the session of the owning runner", async () => {
  const { server, start, root, wait, controller, configuration, enable, connect } =
    await createRunnerFixture();
  const host = createSqliteHostDatabaseManager({
    configDir: join(root, "server"),
    taskWorkflows: builtinTaskWorkflows,
  });
  const local = createSqliteRunnerStoreManager({ configRoot: join(root, "alpha") });
  const db = new Database(join(root, "server", "database.sqlite"), { readwrite: true });
  try {
    const { runnerId } = await connect("alpha");
    const { runnerId: other } = await connect("beta");
    const repoPath = await createCheckout(join(root, "repo"));
    const second = await createCheckout(join(root, "other"));
    const workspaceId = await register(server, runnerId, repoPath);
    const bound = await run(attachFolder(server, workspaceId, other, second));
    expect(bound.checkouts).toHaveLength(2);
    // Both runners own a session with the same native ID.
    for (const [id, owner, profile] of [
      ["on-alpha", runnerId, "codex"],
      ["on-beta", other, "beta-profile"],
    ] as const)
      db.query(`INSERT INTO workspace_sessions(
        workspace_id, id, runtime_kind, runtime_profile_id, runner_id, external_session_id,
        execution_kind, working_directory, created_at_ms, updated_at_ms
      ) VALUES (?, ?, 'codex', ?, ?, 'native', 'local_repo_root', ?, 1000, 1000)`).run(
        workspaceId,
        id,
        profile,
        owner,
        repoPath,
      );
    const ref = {
      workspaceId,
      runnerId,
      runtimeKind: "codex" as const,
      externalSessionId: "native",
      workingDirectory: repoPath,
    };
    const { registry } = server.runners;
    const alpha = await run(registry.resolve({ runnerId }));
    const beta = await run(registry.resolve({ runnerId: other }));
    const sessions = createSqliteRuntimeProfileSessions({ hostDatabase: host });
    expect(await run(withRunner(alpha, sessions.findSessionProfileId(ref)))).toBe("codex");
    expect(await run(withRunner(beta, sessions.findSessionProfileId(ref)))).toBe("beta-profile");
    const counts = sessions.countSavedSessions(["codex", "beta-profile"]);
    expect(await run(withRunner(alpha, counts))).toEqual({ codex: 1, "beta-profile": 0 });
    const lost = Promise.all([wait(runnerId, "offline"), wait(other, "offline")]);
    await run(controller.disable());
    await lost;
    const remove = server.dispatch("workspace_remove", { workspaceId, removeTaskWorktrees: false });
    expect(await refusal(remove)).toContain("is offline");
    const [offline] = await run(server.dispatch("workspace_list", {}));
    expect(offline?.checkouts.map((binding) => binding.checkout)).toEqual([null, null]);
    const active = await run(server.dispatch("workspace_session_list_active", { workspaceId }));
    expect(active.map((row) => row.runnerId).sort()).toEqual([runnerId, other].sort());
    const facts = createSqliteJournalStore(local);
    await run(
      facts.append({
        kind: "user_message_accepted",
        ref,
        userMessageId: "input",
        userMessageHash: "hash",
        titleText: "",
        startedAtMs: 2000,
        model: null,
        submissionId: "question",
      }),
    );
    await run(facts.append({ kind: "session_activity", rootRef: ref, atMs: 4000 }));
    await enable(configuration.listenPort);
    await Promise.all([wait(runnerId, "online"), wait(other, "online")]);
    expect(
      db.query("SELECT runner_id FROM runner_journal_cursors WHERE applied_cursor > 0").values(),
    ).toEqual([[runnerId]]);
    expect(db.query("SELECT runner_id, user_message_id FROM agent_session_turns").values()).toEqual(
      [[runnerId, "input"]],
    );
    const session = (sessionId: string) =>
      run(server.dispatch("workspace_session_get", { workspaceId, sessionId }));
    expect((await session("on-alpha")).lastActivityAt).toBe(4000);
    expect((await session("on-beta")).lastActivityAt).not.toBe(4000);
    const sibling = await start();
    const notices: number[] = [];
    const stop = sibling.runners.subscribe((list) => notices.push(list.revision));
    try {
      expect(await run(sibling.runners.registry.listBindings())).toHaveLength(2);
      expect((await run(remove)).catalog.openWorkspaces).toEqual([]);
      expect(notices.length).toBeGreaterThan(0);
      expect(await run(sibling.runners.registry.listBindings())).toEqual([]);
    } finally {
      stop();
    }
    for (const id of [runnerId, other]) {
      const current = await run(server.runners.registry.resolve({ runnerId: id }));
      expect(await run(current.link.runner.invoke("checkouts.read", { workspaceId }))).toBeNull();
    }
  } finally {
    db.close();
    await run(local.dispose());
    await run(host.dispose());
  }
}, 15000);
