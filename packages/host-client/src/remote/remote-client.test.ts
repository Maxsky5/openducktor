import {
  createAuthorizedRemoteTestClient as createRemoteHostClient,
  TEST_HOST_ID,
  TEST_CONNECTION_TOKEN,
  testJsonResponse,
} from "./test-support/authorization";
import {
  createFakeHostChannel,
  type FakeHostChannelOptions,
  type FakeHostChannelReply,
} from "./test-support/host-channel";
import { expect, jest, onTestFinished, spyOn, test } from "bun:test";
import {
  HOST_CHANNEL_SILENCE_LIMIT_MS,
  HOST_CHANNEL_SUBPROTOCOL,
  REMOTE_BASELINE_CAPABILITIES,
  REMOTE_HOST_CHANNEL_PROBE_CAPABILITY,
  REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
  REMOTE_COMPACT_TASK_LIST_CAPABILITY,
  REMOTE_CONNECTION_HEADER,
  REMOTE_HISTORY_TOOL_DETAILS_CAPABILITY,
  REMOTE_MAX_REPLY_BYTES,
  REMOTE_PROTOCOL_VERSION,
  TERMINAL_PROTOCOL_SUBPROTOCOL,
  type AgentSessionHistoryMessage,
  type AgentSessionHistoryPage,
  type HostChannelError,
  type HostCommandInputRecord,
  type HostErrorResponse,
  type HostEventEnvelope,
  type NotificationStreamFrame,
  type RemoteHostDescriptor,
  type RemoteClientHello,
  type StartupOperationSnapshot,
  type TaskEventStreamFrame,
} from "@openducktor/contracts";
import { RemoteConnectionError, RemoteReplyTooLargeError, type RemoteTransport } from "./index";
import { openRemoteSocket } from "./socket";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";
const encoder = new TextEncoder();
const hello: RemoteClientHello = {
  appVersion: "mobile-7",
  supportedProtocolVersions: [REMOTE_PROTOCOL_VERSION],
  requiredCapabilities: [...REMOTE_BASELINE_CAPABILITIES],
  optionalCapabilities: [],
};
const descriptor: RemoteHostDescriptor = {
  shell: "web",
  appVersion: "host-2",
  hostInstanceId: "instance-1",
  hostId: TEST_HOST_ID,
  accessPolicy: "pairing",
  protocols: [
    { version: REMOTE_PROTOCOL_VERSION, capabilities: [...REMOTE_BASELINE_CAPABILITIES] },
  ],
};
/** Waits for later tasks until `done` holds. The fake host delivers each frame in a later task. */
const until = async (done: () => boolean): Promise<void> => {
  for (let wait = 0; wait < 100 && !done(); wait += 1)
    await new Promise((resolve) => setTimeout(resolve, 5));
};
const accepted = (host: RemoteHostDescriptor) =>
  testJsonResponse({
    status: "accepted",
    connectionToken: TEST_CONNECTION_TOKEN,
    host,
    connectionId: crypto.randomUUID(),
    protocolVersion: REMOTE_PROTOCOL_VERSION,
    missingOptionalCapabilities: [],
  });
const refused = (code: "function_unavailable" | "consumer_overflow"): HostChannelError => ({
  kind: "refused",
  failure: { code, message: "The host refused this request.", nextAction: "Do something else." },
});
type Invoke = (
  command: string,
  args: HostCommandInputRecord,
) => FakeHostChannelReply | Promise<FakeHostChannelReply>;

/** A host with the baseline capabilities, the optional `capabilities`, and a fake channel. */
const fixture = (
  capabilities: readonly string[] = [],
  channelOptions: FakeHostChannelOptions = {},
) => {
  const host: RemoteHostDescriptor = {
    ...descriptor,
    protocols: [
      {
        version: REMOTE_PROTOCOL_VERSION,
        capabilities: [...REMOTE_BASELINE_CAPABILITIES, ...capabilities],
      },
    ],
  };
  let invoke: Invoke = () => ({ result: null });
  const boundary = { epoch: crypto.randomUUID(), sequence: 4 };
  const channel = createFakeHostChannel({
    taskBoundary: boundary,
    initialTaskFrames: (cursor) => [{ type: "snapshot_required", cursor, reason: "buffer_gap" }],
    invoke: (command, args) => invoke(command, args),
    ...channelOptions,
  });
  const requests: string[] = [];
  const sockets: Array<{ url: string; protocol: string }> = [];
  const transport: RemoteTransport = {
    async request(method, url) {
      requests.push(`${method} ${url}`);
      if (url.endsWith("/connections")) return accepted(host);
      if (method === "DELETE") return testJsonResponse(null, 204);
      return testJsonResponse(host);
    },
    openSocket: (url, protocol, headers, signal, onFrame, onClose) => {
      sockets.push({ url, protocol });
      return openRemoteSocket(channel.createSocket, protocol, headers, signal, onFrame, onClose);
    },
  };
  return {
    /** A client of this host without optional capabilities or client state to restore. */
    client: () =>
      createRemoteHostClient("https://host.example/remote", hello, transport, async () => {}),
    transport,
    requests,
    sockets,
    boundary,
    channel,
    setInvoke(next: Invoke) {
      invoke = next;
    },
    /** Closes the channel before it answers, as a lost reply does. */
    loseReply(): FakeHostChannelReply {
      channel.closeAll();
      return "none";
    },
    connections: () => requests.filter((request) => request.endsWith("/connections")).length,
  };
};

type Timer = ReturnType<typeof setTimeout>;
type TimerCallback = (...args: unknown[]) => void;

/** Replaces `setTimeout` for one test. The replacement keeps the call shape of the real one. */
const spyOnSetTimeout = (
  implementation: (callback: TimerCallback, delay?: number, ...args: unknown[]) => Timer,
) =>
  spyOn(globalThis, "setTimeout").mockImplementation(
    // SAFETY: the replacement has the call signature of `setTimeout`. Only Node's `__promisify__`
    // member, which no test calls, is missing.
    implementation as typeof setTimeout,
  );

/** Replaces `clearTimeout` for one test. Every timer of these tests comes from `setTimeout`. */
const spyOnClearTimeout = (implementation: (timer: Timer | undefined) => void) =>
  spyOn(globalThis, "clearTimeout").mockImplementation(
    // SAFETY: tests clear only the timers that `setTimeout` returned, never a string or a number.
    implementation as typeof clearTimeout,
  );

/** Runs the first reconnect on the next timer task and leaves transport deadlines intact. */
const skipReconnectDelay = () => {
  const original = globalThis.setTimeout;
  const timers = spyOnSetTimeout((callback, delay, ...args) =>
    original(callback, delay !== undefined && delay >= 125 && delay <= 500 ? 0 : delay, ...args),
  );
  onTestFinished(() => {
    timers.mockRestore();
  });
};

/** The callbacks of the timers that a test starts with `delay`. The timers still run. */
const captureTimers = (...delays: number[]): Array<() => void> => {
  const callbacks: Array<() => void> = [];
  const original = globalThis.setTimeout;
  const timers = spyOnSetTimeout((callback, wait, ...args) => {
    const timer = original(callback, wait, ...args);
    if (wait !== undefined && delays.includes(wait))
      callbacks.push(() => {
        clearTimeout(timer);
        callback(...args);
      });
    return timer;
  });
  onTestFinished(() => {
    timers.mockRestore();
  });
  return callbacks;
};

const helloWith = (...optionalCapabilities: string[]): RemoteClientHello => ({
  ...hello,
  optionalCapabilities,
});
const waitForConnectionState = (
  remote: ReturnType<typeof createRemoteHostClient>,
  status: ReturnType<typeof remote.readState>["status"],
): Promise<void> => {
  const reached = Promise.withResolvers<void>();
  const unsubscribe = remote.subscribeState((state) => {
    if (state.status === status) reached.resolve();
  });
  return reached.promise.finally(unsubscribe);
};
const runtimeEvent: HostEventEnvelope = {
  channel: "openducktor://runtime-changed",
  payload: { type: "runtime_impact_changed", runtimeKinds: ["opencode"] },
};

test("does not invoke a handoff when the remote channel opens on a replacement host", async () => {
  const f = fixture();
  const remote = createRemoteHostClient("https://host.example", hello, f.transport, async () => {});
  const connecting = remote.connect();
  try {
    const refusal = await remote.client
      .agentChatHandoffSend(
        {
          chat: {
            kind: "workspace_session",
            workspaceId: "workspace",
            sessionId: "chat",
          },
          expectedActive: {
            runtimeKind: "opencode",
            workingDirectory: "/repo",
            externalSessionId: "source",
          },
          destination: { runtimeKind: "codex", providerId: "openai", modelId: "gpt" },
          submissionId: "send",
          parts: [{ kind: "text", text: "hello" }],
        },
        { expectedHostEpoch: "previous-host" },
      )
      .catch((cause: unknown) => cause);
    await connecting;
    expect(refusal).toMatchObject({ message: expect.stringContaining("host changed") });
    expect(f.channel.requests.filter(({ method }) => method === "invoke")).toEqual([]);
    expect(remote.readState().status).toBe("connected");
  } finally {
    await remote.disconnect();
  }
});

test("applies a finite synchronization barrier and canonicalizes manual addresses", async () => {
  const f = fixture();
  const syncing = Promise.withResolvers<void>();
  const applied = Promise.withResolvers<void>();
  const statuses: string[] = [];
  const remote = createRemoteHostClient(
    "http://HOST.example:80/remote",
    hello,
    f.transport,
    async () => {
      syncing.resolve();
      await applied.promise;
    },
  );
  remote.subscribeState((state) => statuses.push(state.status));
  try {
    const connection = remote.connect();
    await syncing.promise;
    expect(statuses.at(-1)).toBe("synchronizing");
    applied.resolve();
    await connection;
    expect(statuses.at(-1)).toBe("connected");
    expect(f.requests[0]).toBe("GET http://host.example/remote");
    expect(f.sockets).toEqual([
      { url: "ws://host.example/remote/channel", protocol: HOST_CHANNEL_SUBPROTOCOL },
    ]);
  } finally {
    applied.resolve();
    await remote.disconnect();
  }
});

test.each(["recovery read", "host restart"])(
  "releases the admission after a failed %s",
  async (stage) => {
    const f = fixture();
    f.setInvoke(() => ({
      error: { kind: "host", response: { error: "The workspace is no longer available." } },
    }));
    if (stage === "host restart") {
      const request = f.transport.request;
      f.transport.request = async (...args) => {
        const response = await request(...args);
        if (args[1].endsWith("/connections"))
          return accepted({ ...descriptor, hostInstanceId: "restarted-host" });
        return response;
      };
    }
    const remote = createRemoteHostClient("https://host.example", hello, f.transport, async () => {
      await remote.client.workspaceGetSettingsSnapshot();
    });
    try {
      const failure = await remote.connect().catch((cause: unknown) => cause);
      expect(failure).toMatchObject({
        failure: { code: stage === "host restart" ? "unavailable" : "synchronization_failed" },
      });
      expect(f.requests).toContain("DELETE https://host.example/connections/current");
    } finally {
      await remote.disconnect();
    }
  },
);

test("an already canceled connection stays idle without contacting the host", async () => {
  const f = fixture();
  const remote = createRemoteHostClient("https://host.example", hello, f.transport, async () => {});
  const statuses: string[] = [];
  const unsubscribe = remote.subscribeState((state) => statuses.push(state.status));
  const reason = new Error("The user canceled the connection.");
  try {
    await expect(remote.connect({ signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(statuses).toEqual(["idle"]);
    expect(f.requests).toEqual([]);
    expect(f.sockets).toEqual([]);
  } finally {
    unsubscribe();
    await remote.disconnect();
  }
});

test("a canceled negotiation releases its admission without disturbing the next connection", async () => {
  const f = fixture();
  f.setInvoke(() => ({ result: "linux" }));
  const admitted = Promise.withResolvers<string>();
  const reply = Promise.withResolvers<void>();
  const released: string[] = [];
  const request = f.transport.request;
  let first = true;
  f.transport.request = async (...args) => {
    if (args[0] === "DELETE") released.push(args[2][REMOTE_CONNECTION_HEADER]!);
    const response = await request(...args);
    if (!args[1].endsWith("/connections") || !first) return response;
    first = false;
    return {
      ...response,
      body: (async function* () {
        for await (const chunk of response.body) {
          admitted.resolve(JSON.parse(new TextDecoder().decode(chunk)).connectionId);
          await reply.promise;
          yield chunk;
        }
      })(),
    };
  };
  const remote = createRemoteHostClient("https://host.example", hello, f.transport, async () => {});
  const canceled = remote.connect().catch((cause: unknown) => cause);
  let stopped = false;
  try {
    const id = await admitted.promise;
    const stopping = remote.disconnect().then(() => {
      stopped = true;
    });
    await remote.connect();
    expect(stopped).toBe(false);
    reply.resolve();
    await stopping;
    expect(await canceled).toMatchObject({ name: "AbortError" });
    expect(stopped).toBe(true);
    expect(released).toEqual([id]);
    expect(remote.readState().status).toBe("connected");
    expect(await remote.client.systemGetPlatform(RUNNER_ID)).toBe("linux");
  } finally {
    reply.resolve();
    await canceled;
    await remote.disconnect();
  }
});

test("a redirected request releases its transport request", async () => {
  const f = fixture();
  const signals: AbortSignal[] = [];
  f.transport.request = async (_method, _url, _headers, signal) => {
    signals.push(signal);
    return {
      status: 302,
      headers: { location: "https://elsewhere.example" },
      body: (async function* () {
        yield encoder.encode("Moved");
      })(),
    };
  };
  const remote = createRemoteHostClient("https://host.example", hello, f.transport, async () => {});
  try {
    const failure = await remote.connect().catch((cause: unknown) => cause);
    expect(failure).toMatchObject({ failure: { code: "invalid_endpoint" } });
    expect(signals.length).toBeGreaterThan(0);
    // A native transport keeps a request until its body ends or its signal aborts.
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  } finally {
    await remote.disconnect();
  }
});

test.each([
  ["the HTML page of a proxy", 502, "<html><body>502 Bad Gateway</body></html>"],
  ["an empty body", 502, ""],
  ["the plain text of the host", 403, "Request host is not allowed."],
])("an HTTP error with %s names its status", async (_body, status, body) => {
  const f = fixture();
  f.transport.request = async () => ({
    status,
    headers: {},
    body: (async function* () {
      yield encoder.encode(body);
    })(),
  });
  const remote = createRemoteHostClient("https://host.example", hello, f.transport, async () => {});
  try {
    const failure = await remote.connect().catch((cause: unknown) => cause);
    expect(failure).toMatchObject({
      failure: {
        code: "transport_failure",
        message: `Remote request failed with HTTP ${status}.`,
      },
    });
  } finally {
    await remote.disconnect();
  }
});

test("a file transfer can outlast its completed setup deadline", async () => {
  const f = fixture();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const deadlines = new Map<ReturnType<typeof setTimeout>, () => void>();
  const timers = spyOnSetTimeout((callback, delay, ...args) => {
    const timer = nativeSetTimeout(callback, delay, ...args);
    if (delay === 10_000) deadlines.set(timer, () => callback(...args));
    return timer;
  });
  const clears = spyOnClearTimeout((timer) => {
    if (timer !== undefined) deadlines.delete(timer);
    nativeClearTimeout(timer);
  });
  const request = f.transport.request;
  f.transport.request = async (...args) => {
    if (!args[1].includes("/local-attachment-preview")) return request(...args);
    return {
      status: 200,
      headers: { "content-type": "text/plain" },
      body: (async function* () {
        started.resolve();
        await finish.promise;
        yield encoder.encode("file contents");
      })(),
    };
  };
  const remote = createRemoteHostClient("https://host.example", hello, f.transport, async () => {});
  try {
    await remote.connect();
    const result = remote
      .readStagedPreview({ runnerId: RUNNER_ID, path: "file.txt" }, new AbortController().signal)
      .catch((cause: unknown) => cause);
    await started.promise;
    for (const expire of deadlines.values()) expire();
    finish.resolve();
    expect(await result).toMatchObject({ bytes: encoder.encode("file contents") });
  } finally {
    finish.resolve();
    await remote.disconnect();
    for (const timer of deadlines.keys()) nativeClearTimeout(timer);
    timers.mockRestore();
    clears.mockRestore();
  }
});

test("leaves no abort listener on the caller signal after a file read", async () => {
  const f = fixture();
  const remote = createRemoteHostClient("https://host.example", hello, f.transport, async () => {});
  try {
    await remote.connect();
    const caller = new AbortController();
    const added = spyOn(caller.signal, "addEventListener");
    const removed = spyOn(caller.signal, "removeEventListener");

    await remote.readStagedPreview({ runnerId: RUNNER_ID, path: "file.txt" }, caller.signal);

    expect(added).toHaveBeenCalled();
    expect(removed.mock.calls.length).toBe(added.mock.calls.length);
  } finally {
    await remote.disconnect();
  }
});

test.each(["idle", "synchronizing", "disconnected"])(
  "%s state listener errors leave connection and recovery intact",
  async (status) => {
    const f = fixture();
    const retry = Promise.withResolvers<() => void>();
    const recovered = Promise.withResolvers<void>();
    const original = globalThis.setTimeout;
    const timers = spyOnSetTimeout((callback, delay, ...args) => {
      const timer = original(callback, delay, ...args);
      if (delay !== undefined && delay >= 125 && delay <= 250)
        retry.resolve(() => {
          clearTimeout(timer);
          callback(...args);
        });
      return timer;
    });
    const report = spyOn(console, "error").mockImplementation(() => {});
    const failure = new Error("The connection view failed.");
    let listening = true;
    const remote = f.client();
    const states: string[] = [];
    try {
      remote.subscribeState((state) => {
        if (listening && state.status === status) throw failure;
      });
      remote.subscribeState((state) => {
        states.push(state.status);
        if (state.status === "connected" && state.generation === 2) recovered.resolve();
      });
      await remote.connect();
      if (status === "disconnected") {
        f.setInvoke(() => f.loseReply());
        const result = await remote.client.setTheme("dark").catch((cause: unknown) => cause);
        expect(result).toMatchObject({ failure: { code: "outcome_unknown" } });
        f.setInvoke(() => ({ result: null }));
        (await retry.promise)();
        await recovered.promise;
        expect(remote.readState().generation).toBe(2);
      }
      expect(remote.readState().status).toBe("connected");
      expect(states).toContain(status);
      expect(states.at(-1)).toBe("connected");
      expect(report).toHaveBeenCalledWith(expect.any(String), failure);
    } finally {
      listening = false;
      await remote.disconnect();
      timers.mockRestore();
      report.mockRestore();
    }
  },
);

test("a slow command keeps its result after the setup deadlines pass", async () => {
  const f = fixture();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const deadlines = captureTimers(10_000);
  let commands = 0;
  f.setInvoke(async () => {
    commands += 1;
    started.resolve();
    await finish.promise;
    return { result: null };
  });
  const remote = f.client();
  try {
    await remote.connect();
    const command = remote.client.setTheme("dark").then(
      () => ({ status: "completed" }),
      (cause: unknown) => ({ status: "failed", failure: cause }),
    );
    await started.promise;
    for (const deadline of deadlines) deadline();
    finish.resolve();
    expect(await command).toEqual({ status: "completed" });
    expect(remote.readState().status).toBe("connected");
    expect(commands).toBe(1);
  } finally {
    finish.resolve();
    await remote.disconnect();
  }
});

test("disconnect cancels a slow command reply without resending work", async () => {
  const f = fixture();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let commands = 0;
  f.setInvoke(async () => {
    commands += 1;
    started.resolve();
    await finish.promise;
    return { result: null };
  });
  const remote = f.client();
  try {
    await remote.connect();
    const command = remote.client.setTheme("dark").catch((cause: unknown) => cause);
    await started.promise;
    await remote.disconnect();
    expect(await command).toMatchObject({ failure: { code: "outcome_unknown" } });
    expect(remote.readState().status).toBe("idle");
    expect(commands).toBe(1);
  } finally {
    finish.resolve();
    await remote.disconnect();
  }
});

test("an aborted command rejects with the caller reason and keeps the connection", async () => {
  const f = fixture();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let checks = 0;
  f.setInvoke(async (command) => {
    if (command !== "git_check") return { result: null };
    checks += 1;
    started.resolve();
    await finish.promise;
    return { result: { gitOk: true, gitVersion: "2.0.0" } };
  });
  const remote = f.client();
  try {
    await remote.connect();
    const caller = new AbortController();
    const check = remote.client
      .gitCheck(RUNNER_ID, { signal: caller.signal })
      .catch((cause: unknown) => cause);
    await started.promise;
    const timeout = new Error("Timed out after 15000ms");
    caller.abort(timeout);
    expect(await check).toBe(timeout);
    finish.resolve();
    expect(remote.readState().status).toBe("connected");
    await remote.client.setTheme("dark");
    expect(checks).toBe(1);
    expect(f.connections()).toBe(1);
  } finally {
    finish.resolve();
    await remote.disconnect();
  }
});

test("a command aborted before it is sent is never sent", async () => {
  const f = fixture();
  const remote = f.client();
  try {
    await remote.connect();
    const caller = new AbortController();
    const reason = new Error("The view closed.");
    caller.abort(reason);
    expect(
      await remote.client.gitCheck(RUNNER_ID, { signal: caller.signal }).catch((cause) => cause),
    ).toBe(reason);
    expect(f.channel.requests.some((request) => request.method === "invoke")).toBe(false);
  } finally {
    await remote.disconnect();
  }
});

test.each(["host", "notification"])(
  "%s listener errors leave delivery and replay intact",
  async (kind) => {
    const f = fixture();
    const notification: NotificationStreamFrame = {
      type: "health",
      cursor: { epoch: crypto.randomUUID(), sequence: 3 },
      health: { scope: "workspace", source: "task", message: "Task store is slow." },
    };
    const remote = f.client();
    const failure = new Error("The view listener failed.");
    const fail = () => {
      throw failure;
    };
    const received: unknown[] = [];
    const stop =
      kind === "host" ? remote.subscribeHostEvents(fail) : remote.subscribeNotifications(fail);
    if (kind === "host") remote.subscribeHostEvents((value) => received.push(value));
    else
      remote.subscribeNotifications((value) => {
        if (value.type !== "attached") received.push(value);
      });
    const statuses: string[] = [];
    remote.subscribeState((state) => statuses.push(state.status));
    const report = spyOn(console, "error").mockImplementation(() => {});
    try {
      await remote.connect();
      const payload = kind === "host" ? runtimeEvent : notification;
      if (kind === "host") f.channel.emit(runtimeEvent);
      else f.channel.notify(notification);
      await until(() => received.length > 0);
      expect(received).toEqual([payload]);
      expect(report).toHaveBeenCalledWith(expect.any(String), failure);
      expect(f.channel.sockets).toHaveLength(1);
      expect(statuses).not.toContain("disconnected");
      stop();
      await remote.retry();
      const reopened = f.channel.requests.filter((request) => request.method === "events.open");
      expect(reopened.at(-1)).toMatchObject(
        kind === "host"
          ? { cursor: { hostEpoch: "fake-host-epoch", hostEventId: 1 } }
          : { notificationCursor: notification.cursor },
      );
      expect(remote.readState().status).toBe("connected");
    } finally {
      await remote.disconnect();
      report.mockRestore();
    }
  },
);

test("a reconnect receives the host events that it missed", async () => {
  const f = fixture();
  const remote = f.client();
  const received: HostEventEnvelope[] = [];
  remote.subscribeHostEvents((event) => received.push(event));
  try {
    await remote.connect();
    f.channel.emit(runtimeEvent);
    await until(() => received.length === 1);
    const stopping = remote.retry();
    const missed: HostEventEnvelope = {
      channel: "openducktor://runtime-changed",
      payload: { type: "runtime_impact_changed", runtimeKinds: ["codex"] },
    };
    f.channel.emit(missed);
    await stopping;
    await until(() => received.length === 2);
    expect(received).toEqual([runtimeEvent, missed]);
  } finally {
    await remote.disconnect();
  }
});

test.each(["asset", "preview"])("%s reads wait for pending admission", async (kind) => {
  const f = fixture();
  const started = Promise.withResolvers<void>();
  const admitted = Promise.withResolvers<void>();
  const request = f.transport.request;
  const bytes = Uint8Array.of(0, 13, 255);
  let reads = 0;
  f.transport.request = async (method, url, headers, signal, body) => {
    if (url.endsWith("/connections")) {
      started.resolve();
      await admitted.promise;
    }
    if (url.includes("/task-assets/") || url.includes("/local-attachment-preview")) {
      reads += 1;
      expect(headers[REMOTE_CONNECTION_HEADER]).toBeDefined();
      return {
        status: 200,
        headers: { "content-type": "image/png" },
        body: (async function* () {
          yield bytes;
        })(),
      };
    }
    return request(method, url, headers, signal, body);
  };
  const remote = f.client();
  let result: ReturnType<typeof remote.readStagedPreview> | undefined;
  remote.subscribeState((state) => {
    if (state.status !== "connecting") return;
    const signal = new AbortController().signal;
    result =
      kind === "asset"
        ? remote.readTaskAsset(
            {
              workspaceId: "workspace",
              taskId: "task",
              scope: "description",
              assetId: "550e8400-e29b-41d4-a716-446655440000",
            },
            signal,
          )
        : remote.readStagedPreview({ runnerId: RUNNER_ID, path: "preview.png" }, signal);
    void result.catch(() => {});
  });
  try {
    const connection = remote.connect();
    await started.promise;
    expect(reads).toBe(0);
    admitted.resolve();
    await connection;
    expect(result).toBeDefined();
    const resource = await result!;
    expect(resource.bytes).toEqual(bytes);
    expect(resource.headers["content-type"]).toBe("image/png");
    expect(reads).toBe(1);
  } finally {
    admitted.resolve();
    await remote.disconnect();
  }
});

test.each(["view closes", "connection changes", "admission fails"])(
  "a pending resource read stops when %s",
  async (reason) => {
    const f = fixture();
    const started = Promise.withResolvers<void>();
    const admitted = Promise.withResolvers<void>();
    const request = f.transport.request;
    let reads = 0;
    f.transport.request = async (method, url, headers, signal, body) => {
      if (url.endsWith("/connections")) {
        started.resolve();
        await admitted.promise;
        if (reason === "admission fails")
          return testJsonResponse(
            {
              status: "rejected",
              failure: {
                code: "protocol_mismatch",
                message: "No shared protocol.",
                nextAction: "Update the client.",
              },
            },
            426,
          );
      }
      if (url.includes("/local-attachment-preview")) reads += 1;
      return request(method, url, headers, signal, body);
    };
    const remote = f.client();
    try {
      const connection = remote.connect();
      void connection.catch(() => {});
      await started.promise;
      const view = new AbortController();
      const result = remote
        .readStagedPreview({ runnerId: RUNNER_ID, path: "preview.png" }, view.signal)
        .catch((cause) => cause);
      if (reason === "view closes") {
        const closed = new Error("View closed.");
        view.abort(closed);
        expect(await result).toBe(closed);
      } else if (reason === "connection changes") {
        const stopping = remote.disconnect();
        expect(await result).toMatchObject({ name: "AbortError" });
        admitted.resolve();
        await stopping;
        await remote.connect();
      } else {
        admitted.resolve();
        expect(await result).toMatchObject({ failure: { code: "protocol_mismatch" } });
      }
      admitted.resolve();
      await connection.catch(() => {});
      expect(reads).toBe(0);
    } finally {
      admitted.resolve();
      await remote.disconnect();
    }
  },
);

test("task readiness waits for the captured snapshot acknowledgement and invalidates old handles", async () => {
  const f = fixture();
  const remote = f.client();
  try {
    await remote.connect();
    const received = Promise.withResolvers<TaskEventStreamFrame>();
    const handle = await remote.subscribeTaskStream({ cursor: null }, (value) =>
      received.resolve(value),
    );
    let ready = false;
    void handle.ready.then(
      () => {
        ready = true;
      },
      () => {},
    );
    const initial = await received.promise;
    await Promise.resolve();
    expect(ready).toBe(false);
    await handle.acknowledge(initial.cursor);
    await handle.ready;
    expect(ready).toBe(true);
    expect(f.channel.requests.filter((request) => request.method === "task_events.ack")).toEqual([
      expect.objectContaining({ cursor: f.boundary }),
    ]);
    await remote.retry();
    await expect(handle.acknowledge(f.boundary)).rejects.toMatchObject({
      failure: { code: "connection_expired" },
    });
  } finally {
    await remote.disconnect();
  }
});

test("a task subscription from the replay boundary is ready at once", async () => {
  const f = fixture([], { initialTaskFrames: () => [] });
  const remote = f.client();
  try {
    await remote.connect();
    const handle = await remote.subscribeTaskStream({ cursor: f.boundary }, () => {});
    await handle.ready;
  } finally {
    await remote.disconnect();
  }
});

test("unsubscribe stops task delivery and releases the lease", async () => {
  const f = fixture([], { initialTaskFrames: () => [] });
  const remote = f.client();
  try {
    await remote.connect();
    const frames: TaskEventStreamFrame[] = [];
    const handle = await remote.subscribeTaskStream({ cursor: null }, (frame) =>
      frames.push(frame),
    );
    const subscribe = f.channel.requests.find(
      (request) => request.method === "task_events.subscribe",
    );
    expect(subscribe).toBeDefined();
    await handle.unsubscribe();
    const release = f.channel.requests.find((request) => request.method === "task_events.release");
    expect(release).toBeDefined();
    expect(frames).toEqual([]);
    void handle.ready.catch(() => {});
  } finally {
    await remote.disconnect();
  }
});

test.each([false, true])(
  "canceling a task subscription during lease creation releases the lease (cleanup fails: %p)",
  async (cleanupFails) => {
    const opening = Promise.withResolvers<() => void>();
    const f = fixture([], {
      initialTaskFrames: () => [],
      answer: (request, socket) => {
        if (request.method === "task_events.subscribe") {
          opening.resolve(() =>
            socket.send(
              { type: "result", id: request.id },
              JSON.stringify({ subscriptionId: crypto.randomUUID(), replayBoundary: f.boundary }),
            ),
          );
          return "none";
        }
        if (request.method === "task_events.release" && cleanupFails)
          return { error: refused("function_unavailable") };
        return undefined;
      },
    });
    const remote = f.client();
    const abort = new AbortController();
    try {
      await remote.connect();
      const setup = remote
        .subscribeTaskStream({ cursor: null }, () => {}, abort.signal)
        .catch((cause: unknown) => cause);
      const answer = await opening.promise;
      abort.abort();
      answer();
      const result = await setup;
      if (cleanupFails) expect(result).toMatchObject({ failure: { code: "function_unavailable" } });
      else expect(result).toBe(abort.signal.reason);
      expect(f.channel.requests.some((request) => request.method === "task_events.release")).toBe(
        true,
      );
      expect(remote.readState().status).toBe("connected");
    } finally {
      abort.abort();
      await remote.disconnect();
    }
  },
);

test("a refused task subscription keeps the connection", async () => {
  const f = fixture([], {
    answer: (request) =>
      request.method === "task_events.subscribe"
        ? { error: refused("consumer_overflow") }
        : undefined,
  });
  const remote = f.client();
  try {
    await remote.connect();
    const result = await remote
      .subscribeTaskStream({ cursor: null }, () => {})
      .catch((cause: unknown) => cause);
    expect(result).toBeInstanceOf(RemoteConnectionError);
    expect(result).toMatchObject({ failure: { code: "consumer_overflow" } });
    expect(remote.readState().status).toBe("connected");
  } finally {
    await remote.disconnect();
  }
});

test("a terminal opens its own socket with the terminal protocol", async () => {
  const f = fixture();
  const remote = f.client();
  try {
    await remote.connect();
    const terminal = await remote.connectTerminal(
      new AbortController().signal,
      () => {},
      () => {},
    );
    expect(f.sockets.at(-1)).toEqual({
      url: "wss://host.example/remote/terminal",
      protocol: TERMINAL_PROTOCOL_SUBPROTOCOL,
    });
    terminal.close();
  } finally {
    await remote.disconnect();
  }
});

test("failed terminal attempts do not report another close when the host disconnects", async () => {
  const f = fixture();
  const failure = new Error("The WebSocket endpoint is unavailable.");
  const openSocket = f.transport.openSocket;
  f.transport.openSocket = async (...args) => {
    if (args[1] === TERMINAL_PROTOCOL_SUBPROTOCOL) throw failure;
    return openSocket(...args);
  };
  const remote = f.client();
  let closed = 0;
  try {
    await remote.connect();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await remote
        .connectTerminal(
          new AbortController().signal,
          () => {},
          () => {
            closed += 1;
          },
        )
        .catch((cause: unknown) => cause);
      expect(result).toBe(failure);
      expect(remote.readState().status).toBe("connected");
    }
    await remote.disconnect();
    expect(closed).toBe(0);
  } finally {
    await remote.disconnect();
  }
});

test.each([200, 503])(
  "a stalled HTTP %s response body fails within the setup deadline",
  async (status) => {
    const scheduled = captureTimers(10_000);
    const signalSeen = Promise.withResolvers<AbortSignal>();
    const transport: RemoteTransport = {
      request: async (_method, _url, _headers, signal) => {
        signalSeen.resolve(signal);
        return {
          status,
          headers: {},
          body: (async function* () {
            yield await new Promise<Uint8Array>(() => {});
          })(),
        };
      },
      openSocket: async () => {
        throw new Error("unused");
      },
    };
    const remote = createRemoteHostClient(
      "https://host.example/remote",
      hello,
      transport,
      async () => {},
    );
    const statuses: string[] = [];
    remote.subscribeState((state) => statuses.push(state.status));
    try {
      const connection = remote.connect();
      await signalSeen.promise;
      await Promise.resolve();
      scheduled[0]!();
      let failure: unknown;
      try {
        await connection;
      } catch (cause) {
        failure = cause;
      }
      expect(failure).toMatchObject({ failure: { code: "transport_failure" } });
      expect(statuses.at(-1)).toBe("disconnected");
    } finally {
      await remote.disconnect();
    }
  },
);

test("a channel that does not finish setup fails within the setup deadline", async () => {
  const f = fixture([], {
    answer: (request) => (request.method === "events.open" ? "none" : undefined),
  });
  const scheduled = captureTimers(10_000);
  const remote = f.client();
  try {
    const connection = remote.connect().catch((cause: unknown) => cause);
    await until(() => f.channel.requests.some((request) => request.method === "events.open"));
    scheduled.at(-1)!();
    expect(await connection).toMatchObject({
      failure: { code: "transport_failure", message: "The host channel did not finish setup." },
    });
  } finally {
    await remote.disconnect();
  }
});

test.each(["discovery", "channel"])("a malformed %s stops automatic negotiation", async (kind) => {
  const f = fixture([], {
    answer: (request) =>
      request.method === "events.open" ? { result: { broken: true } } : undefined,
  });
  if (kind === "discovery") f.transport.request = async () => testJsonResponse({ wrong: true });
  const states: string[] = [];
  const remote = f.client();
  remote.subscribeState((state) => states.push(state.status));
  try {
    await expect(remote.connect()).rejects.toMatchObject({
      failure: { code: "invalid_protocol" },
    });
    expect(states.at(-1)).toBe("failed");
  } finally {
    await remote.disconnect();
  }
});

test("an invalid frame on an open channel ends the connection", async () => {
  const f = fixture();
  const states: string[] = [];
  const remote = f.client();
  remote.subscribeState((state) => states.push(state.status));
  try {
    await remote.connect();
    f.channel.sockets[0]!.send(
      { type: "host_event", id: 1, name: "message" },
      JSON.stringify({ channel: "openducktor://runtime-changed", payload: { wrong: true } }),
    );
    await until(() => states.at(-1) !== "connected");
    expect(remote.readState()).toMatchObject({
      status: "failed",
      failure: { code: "invalid_protocol" },
    });
  } finally {
    await remote.disconnect();
  }
});

test("a newer host event is skipped, and the connection stays", async () => {
  const f = fixture();
  const remote = f.client();
  const received: HostEventEnvelope[] = [];
  remote.subscribeHostEvents((event) => received.push(event));
  try {
    await remote.connect();
    f.channel.sockets[0]!.send(
      { type: "host_event", id: 1, name: "message" },
      JSON.stringify({ channel: "openducktor://added-later", payload: {} }),
    );
    f.channel.emit(runtimeEvent);
    await until(() => received.length === 1);
    expect(received).toEqual([runtimeEvent]);
    expect(remote.readState()).toMatchObject({ status: "connected", newerHostData: true });
  } finally {
    await remote.disconnect();
  }
});

test("a result of a newer host drops its added fields and list items", async () => {
  const f = fixture();
  f.setInvoke(() => ({
    result: [{ toolId: "vscode", added: true }, { toolId: "added-later-editor" }],
  }));
  const remote = f.client();
  try {
    await remote.connect();
    expect(remote.readState().newerHostData).toBeUndefined();
    expect(await remote.client.systemListOpenInTools(RUNNER_ID)).toEqual([{ toolId: "vscode" }]);
    expect(remote.readState().newerHostData).toBe(true);
  } finally {
    await remote.disconnect();
  }
});

test("an error of a newer kind fails only its command, and the connection stays", async () => {
  const f = fixture();
  // A newer host sends a failure kind that this contract does not list.
  const error: HostChannelError = JSON.parse(
    '{"kind":"host","response":{"failure":{"kind":"added_later_failure"}}}',
  );
  f.setInvoke(() => ({ error }));
  const remote = f.client();
  try {
    await remote.connect();
    for (const command of [
      () => remote.client.systemGetPlatform(RUNNER_ID),
      () => remote.client.setTheme("dark"),
    ])
      expect(await command().catch((cause: unknown) => cause)).toMatchObject({
        failure: { code: "invalid_protocol", nextAction: "Update OpenDucktor on this device." },
      });
    expect(remote.readState()).toMatchObject({ status: "connected", newerHostData: true });
  } finally {
    await remote.disconnect();
  }
});

test("a channel that the host closes reconnects, and requests work again", async () => {
  const f = fixture();
  const remote = f.client();
  skipReconnectDelay();
  try {
    await remote.connect();
    const disconnected = waitForConnectionState(remote, "disconnected");
    f.channel.closeAll();
    await disconnected;
    expect(remote.readState().failure).toMatchObject({ message: "The host channel closed." });
    await waitForConnectionState(remote, "connected");
    expect(f.connections()).toBe(2);
    expect(await remote.client.setTheme("dark")).toBeUndefined();
  } finally {
    await remote.disconnect();
  }
});

test("a silent channel ends the connection", async () => {
  const f = fixture();
  const silenceChecks = captureTimers(HOST_CHANNEL_SILENCE_LIMIT_MS);
  const states: Array<{ status: string; message: string | undefined }> = [];
  const remote = f.client();
  remote.subscribeState((state) =>
    states.push({ status: state.status, message: state.failure?.message }),
  );
  try {
    await remote.connect();
    silenceChecks.at(-1)!();
    expect(states).toContainEqual({
      status: "disconnected",
      message: "The host channel went silent.",
    });
  } finally {
    await remote.disconnect();
  }
});

test("each channel message restarts the silence check", async () => {
  const f = fixture();
  const checks = captureTimers(HOST_CHANNEL_SILENCE_LIMIT_MS);
  const remote = f.client();
  try {
    await remote.connect();
    const before = checks.length;
    f.channel.sockets[0]!.send({ type: "heartbeat" });
    await until(() => checks.length > before);
    expect(checks).toHaveLength(before + 1);
  } finally {
    await remote.disconnect();
  }
});

test("retry connects again without waiting for the release of the old admission", async () => {
  const f = fixture();
  const released = Promise.withResolvers<void>();
  const request = f.transport.request;
  f.transport.request = async (method, url, headers, signal, body) => {
    if (method === "DELETE" && url.endsWith("/connections/current")) {
      await released.promise;
      return testJsonResponse(null, 204);
    }
    return request(method, url, headers, signal, body);
  };
  const remote = createRemoteHostClient(
    "http://host.example:80",
    hello,
    f.transport,
    async () => {},
  );
  try {
    await remote.connect();
    await remote.retry();

    expect(remote.readState().status).toBe("connected");
    expect(
      f.requests.filter((entry) => entry === "POST http://host.example/connections"),
    ).toHaveLength(2);
    const disconnecting = remote.disconnect();
    expect(remote.readState().status).toBe("idle");
    released.resolve();
    await disconnecting;
  } finally {
    released.resolve();
    await remote.disconnect();
  }
});

test("a failed handshake schedules recovery while the old admission is still closing", async () => {
  const f = fixture();
  const releasing = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const request = f.transport.request;
  f.transport.request = async (...args) => {
    if (args[0] === "DELETE") {
      releasing.resolve();
      await released.promise;
    }
    return request(...args);
  };
  f.transport.openSocket = async () => {
    throw new Error("The network changed.");
  };
  const remote = f.client();
  const retries = captureTimers(500);
  const attempt = remote.connect().catch((cause: unknown) => cause);
  try {
    await releasing.promise;
    expect(remote.readState().status).toBe("disconnected");
    expect(retries).toHaveLength(1);
  } finally {
    released.resolve();
    await attempt;
    await remote.disconnect();
  }
});

test("ends the empty body of the connection release", async () => {
  const f = fixture();
  let open = 0;
  const request = f.transport.request;
  f.transport.request = async (method, url, headers, signal, body) => {
    const response = await request(method, url, headers, signal, body);
    if (method !== "DELETE") return response;
    open += 1;
    const inner = response.body[Symbol.asyncIterator]();
    // A native transport keeps a request until its body ends, by a final read or by return.
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      open -= 1;
    };
    return {
      ...response,
      body: {
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            const next = await inner.next();
            if (next.done) end();
            return next;
          },
          return: async () => {
            end();
            return { done: true as const, value: undefined };
          },
        }),
      },
    };
  };
  const remote = f.client();
  await remote.connect();
  await remote.disconnect();
  expect(f.requests).toContain("DELETE https://host.example/remote/connections/current");
  expect(open).toBe(0);
});

test("blocked local network access fails without automatic reconnects until the user retries", async () => {
  const f = fixture();
  const request = f.transport.request;
  let blocked = true;
  let discoveries = 0;
  f.transport.request = async (method, url, headers, signal, body) => {
    if (url === "https://host.example/remote") {
      discoveries += 1;
      if (blocked)
        throw new RemoteConnectionError({
          code: "transport_failure",
          transportCause: "local_network",
          message: "This browser blocked access to your local network.",
          nextAction: "Allow local network access for this site, then select Retry.",
        });
    }
    return request(method, url, headers, signal, body);
  };
  const timers = spyOn(globalThis, "setTimeout");
  const remote = f.client();
  try {
    const failure = await remote.connect().catch((cause: unknown) => cause);
    expect(failure).toMatchObject({ failure: { transportCause: "local_network" } });
    expect(remote.readState()).toMatchObject({
      status: "failed",
      failure: { transportCause: "local_network" },
    });
    // The first automatic reconnect waits 500 ms. The connection never schedules it.
    expect(timers.mock.calls.some(([, delay]) => delay === 500)).toBe(false);
    blocked = false;
    await remote.retry();
    expect(remote.readState().status).toBe("connected");
    expect(discoveries).toBe(2);
  } finally {
    timers.mockRestore();
    await remote.disconnect();
  }
});

test("a read with a lost reply waits for the reconnect and runs again", async () => {
  const f = fixture();
  let reads = 0;
  f.setInvoke((command) => {
    if (command === "custom_agent_role_list" && (reads += 1) === 1) return f.loseReply();
    return { result: [] };
  });
  const remote = f.client();
  skipReconnectDelay();
  try {
    await remote.connect();
    expect(await remote.client.customAgentRoleList()).toEqual([]);
    expect(reads).toBe(2);
    expect(f.connections()).toBe(2);
  } finally {
    await remote.disconnect();
  }
});

test("a mutation with a lost reply is not resent", async () => {
  const f = fixture();
  let sends = 0;
  f.setInvoke(() => {
    sends += 1;
    return f.loseReply();
  });
  const remote = f.client();
  try {
    await remote.connect();
    await expect(remote.client.setTheme("dark")).rejects.toMatchObject({
      failure: { code: "outcome_unknown", message: "The result of set_theme was lost." },
    });
    expect(sends).toBe(1);
  } finally {
    await remote.disconnect();
  }
});

test("a refused command keeps the connection and is not resent", async () => {
  const f = fixture();
  let sends = 0;
  f.setInvoke(() => {
    sends += 1;
    return { error: refused("function_unavailable") };
  });
  const remote = f.client();
  try {
    await remote.connect();
    const failure = await remote.client.customAgentRoleList().catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(RemoteConnectionError);
    expect(failure).toMatchObject({ failure: { code: "function_unavailable" } });
    expect(sends).toBe(1);
    expect(remote.readState().status).toBe("connected");
  } finally {
    await remote.disconnect();
  }
});

test("reads history pages when history.compact_pages.v1 is negotiated while keeping on_demand on full history reads", async () => {
  const input = {
    runnerId: RUNNER_ID,
    workspaceId: "workspace-1",
    runtimeKind: "opencode",
    runtimePolicy: { kind: "opencode" },
    workingDirectory: "/repo",
    externalSessionId: "session-1",
  } as const;
  const sampleMessages: AgentSessionHistoryMessage[] = [
    {
      messageId: "m-1",
      role: "assistant",
      timestamp: "2026-12-20T08:00:00.000Z",
      text: "",
      model: { providerId: "anthropic", modelId: "claude-opus-4-6" },
      parts: [
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-1",
          callId: "p-1",
          tool: "edit",
          toolType: "file_edit",
          status: "completed",
          fileDiffs: [{ file: "src/a.ts", type: "modified", additions: 2, deletions: 1, diff: "" }],
          detailsOmitted: { output: true },
        },
      ],
    },
  ];
  const samplePage: AgentSessionHistoryPage = {
    messages: sampleMessages,
    hasEarlier: true,
    nextBeforeMessageId: "m-1",
    totalMessages: 5,
  };
  const f = fixture([
    REMOTE_HISTORY_TOOL_DETAILS_CAPABILITY,
    REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
  ]);
  const calls: Array<{ command: string; args: unknown }> = [];
  f.setInvoke((command, args) => {
    calls.push({ command, args });
    if (command === "agent_runtime_load_session_history_page") {
      return { result: JSON.parse(JSON.stringify(samplePage)) };
    }
    return { result: JSON.parse(JSON.stringify(sampleMessages)) };
  });
  const remote = createRemoteHostClient(
    "https://host.example/remote",
    helloWith(REMOTE_HISTORY_TOOL_DETAILS_CAPABILITY, REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY),
    f.transport,
    async () => {},
  );
  try {
    await remote.connect();
    await expect(remote.client.agentRuntimeLoadSessionHistory(input)).resolves.toEqual(
      sampleMessages,
    );
    await expect(
      remote.client.agentRuntimeLoadSessionHistoryPage({ ...input, limit: 60, maxBytes: 393216 }),
    ).resolves.toEqual(samplePage);
    expect(calls).toEqual([
      {
        command: "agent_runtime_load_session_history",
        args: { runnerId: RUNNER_ID, input: { ...input, toolDetails: "on_demand" } },
      },
      {
        command: "agent_runtime_load_session_history_page",
        args: {
          runnerId: RUNNER_ID,
          input: { ...input, limit: 60, maxBytes: 393216 },
        },
      },
    ]);
  } finally {
    await remote.disconnect();
  }
});

test("reads a compact task list and rejects invalid records on the same connection", async () => {
  const f = fixture([REMOTE_COMPACT_TASK_LIST_CAPABILITY]);
  const remote = createRemoteHostClient(
    "https://host.example/remote",
    helloWith(REMOTE_COMPACT_TASK_LIST_CAPABILITY),
    f.transport,
    async () => {},
  );
  const workflow = {
    workflow: { id: "ship-feature", revision: 1 },
    workflowSteps: [],
    availableActions: ["request_review"],
    agentWorkflows: {},
  };
  const row = {
    id: "task-1",
    title: "First task",
    status: "open",
    issueType: "feature" as const,
    artifactSummary: {},
    pendingRunnerId: null,
    runnerId: null,
    createdAt: "2026-11-28T00:00:00.000Z",
    updatedAt: "2026-11-28T00:00:00.000Z",
  };
  const scope = { workspaceId: "workspace-1" };
  const compactRow = {
    ...row,
    artifactSummary: { plan: { present: true, updatedAt: null } },
    targetBranch: null,
    directMerge: null,
    projection: 0,
  };
  f.setInvoke(() => ({ result: { projections: [workflow], tasks: [compactRow] } }));
  try {
    await remote.connect();
    await expect(remote.client.tasksList(scope)).resolves.toEqual([
      {
        ...row,
        ...workflow,
        artifactSummary: { plan: { present: true } },
        description: "",
        priority: 2,
        removeWorktreeOnClose: null,
        labels: [],
      },
    ]);
    for (const invalid of [{ priority: 5 }, { projection: 1 }]) {
      f.setInvoke(() => ({
        result: { projections: [workflow], tasks: [{ ...compactRow, ...invalid }] },
      }));
      await expect(remote.client.tasksList(scope)).rejects.toMatchObject({
        failure: { code: "invalid_protocol" },
      });
    }
    const review = { ...workflow, workflow: { id: "review-feature", revision: 1 } };
    f.setInvoke(() => ({
      result: {
        projections: [workflow, { ...review, workflow: { ...review.workflow, added: true } }],
        tasks: [
          { ...compactRow, issueType: "new-task-kind" },
          { ...compactRow, id: "task-2", projection: 1 },
        ],
      },
    }));
    const cards = await remote.client.tasksList(scope);
    expect(cards.map(({ id, workflow }) => ({ id, workflow }))).toEqual([
      { id: "task-2", workflow: review.workflow },
    ]);
    expect(remote.readState().newerHostData).toBe(true);
    expect(remote.readState().status).toBe("connected");
  } finally {
    await remote.disconnect();
  }
});

test("a reply over the size limit fails its read and keeps the connection", async () => {
  const f = fixture();
  let reads = 0;
  f.setInvoke(() => {
    reads += 1;
    return { error: { kind: "reply_too_large", limitBytes: REMOTE_MAX_REPLY_BYTES } };
  });
  const remote = f.client();
  try {
    await remote.connect();
    const failure = await remote.client.customAgentRoleList().catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(RemoteReplyTooLargeError);
    expect(failure).toMatchObject({
      failure: {
        code: "consumer_overflow",
        message: "The host reply is larger than 32 MiB, the limit of this app.",
        nextAction: "Open this item on the host computer.",
      },
    });
    expect(reads).toBe(1);
    expect(remote.readState().status).toBe("connected");
    expect(f.connections()).toBe(1);
  } finally {
    await remote.disconnect();
  }
});

test("a mutation with a reply over the size limit has an unknown outcome", async () => {
  const f = fixture();
  let sends = 0;
  f.setInvoke(() => {
    sends += 1;
    return { error: { kind: "reply_too_large", limitBytes: REMOTE_MAX_REPLY_BYTES } };
  });
  const remote = f.client();
  try {
    await remote.connect();
    await expect(remote.client.setTheme("dark")).rejects.toMatchObject({
      failure: {
        code: "outcome_unknown",
        message: "The result of set_theme is larger than the limit of this app.",
      },
    });
    expect(sends).toBe(1);
    expect(remote.readState().status).toBe("connected");
  } finally {
    await remote.disconnect();
  }
});

test("a startup failure keeps progress and its existing typed validation detail", async () => {
  const f = fixture();
  const startupProgress: StartupOperationSnapshot = {
    context: { startupAttemptId: "attempt", operationId: "create" },
    hostInstanceId: "instance-1",
    revision: 2,
    workspaceId: "workspace",
    scope: { kind: "workspace" },
    phase: "failed",
    ownership: { state: "not_saved" },
    steps: [
      {
        id: "checkout",
        label: "Create checkout",
        state: "failed",
        details: ["Branch already exists."],
      },
    ],
  };
  // The response type also allows extra JSON fields, so its typed failure joins after creation.
  const response: HostErrorResponse = { error: "Choose another branch." };
  response.failure = {
    kind: "workspace_session_validation",
    field: "worktree.branchName",
    startupProgress,
  };
  let sends = 0;
  f.setInvoke(() => {
    sends += 1;
    return { error: { kind: "host", response } };
  });
  const remote = f.client();
  try {
    await remote.connect();
    const failure = await remote.client
      .workspaceSessionStart({ workspaceId: "workspace", sessionId: "session" })
      .catch((cause: unknown) => cause);
    expect(failure).toMatchObject({
      message: "Choose another branch.",
      failure: {
        kind: "workspace_session_validation",
        field: "worktree.branchName",
        startupProgress,
      },
    });
    expect(remote.readState().status).toBe("connected");
    expect(sends).toBe(1);
  } finally {
    await remote.disconnect();
  }
});

test("a task read survives a long background pause", async () => {
  const f = fixture();
  const sent = Promise.withResolvers<void>();
  f.setInvoke(() => {
    sent.resolve();
    return "none";
  });
  const remote = f.client();
  try {
    await remote.connect();
    const tasks = remote.client.tasksList({ workspaceId: "workspace-1" });
    await sent.promise;
    jest.useFakeTimers();
    remote.setActive(false);
    await jest.advanceTimersByTimeAsync(120_000);
    jest.useRealTimers();
    f.setInvoke(() => ({ result: [] }));
    remote.setActive(true);
    expect(await tasks).toEqual([]);
  } finally {
    jest.useRealTimers();
    await remote.disconnect();
  }
});

test("a paused read stops when the caller cancels it", async () => {
  const f = fixture();
  const remote = f.client();
  try {
    await remote.connect();
    remote.setActive(false);
    const caller = new AbortController();
    const cancelled = remote.client.tasksList({ workspaceId: "workspace-1" }, caller.signal);
    caller.abort(new Error("Board closed"));
    await expect(cancelled).rejects.toBe(caller.signal.reason);
  } finally {
    await remote.disconnect();
  }
});

test("a read keeps its remaining reconnect time across a suspension", async () => {
  const f = fixture();
  f.transport.request = async () => {
    throw new Error("Offline");
  };
  const remote = f.client();
  jest.useFakeTimers();
  try {
    await remote.connect().catch(() => {});
    const failures: unknown[] = [];
    const tasks = remote.client
      .tasksList({ workspaceId: "workspace-1" })
      .catch((cause) => failures.push(cause));
    await jest.advanceTimersByTimeAsync(20_000);
    remote.setActive(false);
    await jest.advanceTimersByTimeAsync(120_000);
    remote.setActive(true);
    await jest.advanceTimersByTimeAsync(9_999);
    expect(failures).toEqual([]);
    await jest.advanceTimersByTimeAsync(1);
    expect(failures).toMatchObject([
      { failure: { code: "transport_failure", message: "Offline" } },
    ]);
    await tasks;
  } finally {
    await remote.disconnect();
    jest.useRealTimers();
  }
});

test.each(["retry", "reactivate"])(
  "%s resets the delay after repeated connection failures",
  async (action) => {
    const f = fixture();
    let attempts = 0;
    f.transport.request = async () => {
      attempts += 1;
      throw new Error("Offline");
    };
    const remote = f.client();
    jest.useFakeTimers();
    try {
      await remote.connect().catch(() => {});
      await jest.advanceTimersByTimeAsync(1_500);
      expect(attempts).toBe(3);
      if (action === "retry") await remote.retry().catch(() => {});
      else {
        remote.setActive(false);
        remote.setActive(true);
      }
      await jest.advanceTimersByTimeAsync(499);
      expect(attempts).toBe(4);
      await jest.advanceTimersByTimeAsync(1);
      expect(attempts).toBe(5);
    } finally {
      await remote.disconnect();
      jest.useRealTimers();
    }
  },
);

test("a task read follows the replacement connection during the startup handshake", async () => {
  const f = fixture();
  f.setInvoke(() => ({ result: [] }));
  const opening = Promise.withResolvers<void>();
  const openSocket = f.transport.openSocket;
  f.transport.openSocket = (...args) => {
    opening.resolve();
    return openSocket(...args);
  };
  const remote = f.client();
  try {
    const startup = remote.connect().catch(() => {});
    await opening.promise;
    const tasks = remote.client.tasksList({ workspaceId: "workspace-1" });
    const [result] = await Promise.all([tasks, remote.retry(), startup]);
    expect(result).toEqual([]);
  } finally {
    await remote.disconnect();
  }
});

test("a read during a manual retry waits for the new connection", async () => {
  const f = fixture();
  f.setInvoke(() => ({ result: [] }));
  const remote = f.client();
  try {
    await remote.connect();
    const retrying = remote.retry();
    const read = remote.client.customAgentRoleList();
    await retrying;
    await expect(read).resolves.toEqual([]);
  } finally {
    await remote.disconnect();
  }
});

test("a failed synchronization reconnects by itself", async () => {
  const f = fixture();
  let attempts = 0;
  const remote = createRemoteHostClient(
    "https://host.example/remote",
    hello,
    f.transport,
    async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("A view could not restore its state.");
    },
  );
  skipReconnectDelay();
  try {
    const failure = await remote.connect().catch((cause: unknown) => cause);
    expect(failure).toMatchObject({
      failure: { code: "synchronization_failed" },
    });
    expect(remote.readState()).toMatchObject({
      status: "disconnected",
      failure: { code: "synchronization_failed" },
    });
    await waitForConnectionState(remote, "connected");
    expect(attempts).toBe(2);
  } finally {
    await remote.disconnect();
  }
});

test("replacement and scoped gaps survive failed synchronization until reported", async () => {
  let gaps: string[] = [];
  const f = fixture([], {
    answer: (request, socket) => {
      if (request.method !== "events.open") return undefined;
      socket.send(
        { type: "result", id: request.id },
        JSON.stringify({ hostEpoch: "epoch", hostEventId: 0, hostChanged: false, gaps }),
      );
      socket.send({
        type: "notification",
        frame: { type: "attached", cursor: f.boundary, reason: "new", health: [] },
      });
      return "none";
    },
  });
  let hostInstanceId = descriptor.hostInstanceId;
  const request = f.transport.request;
  f.transport.request = async (method, url, headers, signal, body) => {
    const host = { ...descriptor, hostInstanceId };
    if (url === "https://host.example/remote") return testJsonResponse(host);
    if (url.endsWith("/connections")) return accepted(host);
    return request(method, url, headers, signal, body);
  };
  const observed: { hostChanged: boolean; gaps: string[] }[] = [];
  const remote = createRemoteHostClient(
    "https://host.example/remote",
    hello,
    f.transport,
    async (context) => {
      observed.push({ hostChanged: context.hostChanged, gaps: context.hostReplay.gaps });
      if (observed.length === 2) throw new Error("A repository owner could not restore.");
    },
  );
  try {
    await remote.connect();
    hostInstanceId = "replacement";
    gaps = ["startup", "agent-live:/repo"];
    const failure = await remote.retry().catch((cause: unknown) => cause);
    expect(failure).toMatchObject({ failure: { code: "synchronization_failed" } });
    gaps = [];
    await remote.retry();
    await remote.retry();
    expect(observed).toEqual([
      { hostChanged: false, gaps: [] },
      { hostChanged: true, gaps: ["startup", "agent-live:/repo"] },
      { hostChanged: true, gaps: ["startup", "agent-live:/repo"] },
      { hostChanged: false, gaps: [] },
    ]);
    // A new host process cannot replay the old cursors.
    const opens = f.channel.requests.filter((value) => value.method === "events.open");
    expect(opens[1]).toMatchObject({ cursor: null, notificationCursor: null });
  } finally {
    await remote.disconnect();
  }
});

const probingClient = (options: FakeHostChannelOptions) => {
  const f = fixture([REMOTE_HOST_CHANNEL_PROBE_CAPABILITY], options);
  const remote = createRemoteHostClient(
    "https://host.example/remote",
    helloWith(REMOTE_HOST_CHANNEL_PROBE_CAPABILITY),
    f.transport,
    async () => {},
  );
  return { ...f, remote };
};

test("a resume shares one probe and ignores frames queued before the pause", async () => {
  const { remote, channel } = probingClient({
    answer: (request) => (request.method === "probe" ? "none" : undefined),
  });
  const now = spyOn(Date, "now").mockReturnValue(0);
  const deadlines = captureTimers(350);
  try {
    await remote.connect();
    const first = remote.confirmEventStream();
    const second = remote.confirmEventStream();
    const socket = channel.sockets[0]!;
    socket.send({ type: "heartbeat" });
    const delivered = Promise.withResolvers<void>();
    remote.subscribeHostEvents(() => delivered.resolve());
    channel.emit(runtimeEvent);
    await delivered.promise;
    expect(channel.requests.filter((request) => request.method === "probe")).toHaveLength(1);
    deadlines.at(-1)!();
    expect(await Promise.all([first, second])).toEqual([false, false]);
    expect(remote.readState().status).toBe("disconnected");
    expect(socket.closed).toBe(true);
  } finally {
    now.mockRestore();
    await remote.disconnect();
  }
});

test("a silent invocation detects a dead channel and never repeats a mutation", async () => {
  const f = probingClient({
    answer: (request) => (request.method === "probe" ? "none" : undefined),
  });
  const watches = captureTimers(1_000, 5_000);
  try {
    await f.remote.connect();
    f.setInvoke(() => "none");
    const result = f.remote.client.setTheme("dark").catch((cause: unknown) => cause);
    watches.at(-1)!();
    expect(f.channel.requests.at(-1)?.method).toBe("probe");
    watches.at(-1)!();
    expect(await result).toMatchObject({ failure: { code: "outcome_unknown" } });
    await f.remote.connect();
    expect(f.channel.requests.filter((r) => r.method === "invoke")).toHaveLength(1);
  } finally {
    await f.remote.disconnect();
  }
});

test("a slow command survives a successful channel probe", async () => {
  const f = probingClient({});
  const watches = captureTimers(1_000);
  try {
    await f.remote.connect();
    f.setInvoke(() => "none");
    const result = f.remote.client.setTheme("dark");
    const command = f.channel.requests.at(-1)!;
    watches.at(-1)!();
    expect(await f.remote.confirmEventStream()).toBe(true);
    f.channel.sockets[0]!.send({ type: "result", id: command.id }, "null");
    await result;
    expect(f.connections()).toBe(1);
  } finally {
    await f.remote.disconnect();
  }
});

test("returning on another link cancels the previous check and requires a fresh reply", async () => {
  const { remote, channel } = probingClient({
    answer: (request) => (request.method === "probe" ? "none" : undefined),
  });
  try {
    await remote.connect();
    const first = new AbortController();
    const previous = remote.confirmEventStream(first.signal);
    first.abort();
    const current = remote.confirmEventStream(new AbortController().signal);
    const probes = channel.requests.filter((request) => request.method === "probe");
    expect(probes).toHaveLength(2);
    expect(await previous).toBe(false);
    channel.sockets[0]!.send({ type: "result", id: probes[1]!.id }, "null");
    expect(await current).toBe(true);
    expect(remote.readState().status).toBe("connected");
  } finally {
    await remote.disconnect();
  }
});

test("a slow probe gives the next idle resume more time on the same channel", async () => {
  const f = probingClient({
    answer: (request) => (request.method === "probe" ? "none" : undefined),
  });
  const now = spyOn(Date, "now").mockReturnValue(0);
  const deadlines = captureTimers(700);
  try {
    await f.remote.connect();
    const first = f.remote.confirmEventStream();
    expect(deadlines).toHaveLength(0);
    now.mockReturnValue(300);
    f.channel.sockets[0]!.send({ type: "result", id: f.channel.requests.at(-1)!.id }, "null");
    expect(await first).toBe(true);
    const next = f.remote.confirmEventStream();
    expect(deadlines).toHaveLength(1);
    deadlines[0]!();
    expect(await next).toBe(false);
  } finally {
    now.mockRestore();
    await f.remote.disconnect();
  }
});

test("a resume keeps the longer deadline until the last command completes", async () => {
  const f = probingClient({});
  const idle = captureTimers(350, 700);
  try {
    await f.remote.connect();
    f.setInvoke(() => "none");
    const result = f.remote.client.setTheme("dark");
    const command = f.channel.requests.at(-1)!;
    expect(await f.remote.confirmEventStream()).toBe(true);
    expect(idle).toHaveLength(0);
    f.channel.sockets[0]!.send({ type: "result", id: command.id }, "null");
    await result;
    expect(await f.remote.confirmEventStream()).toBe(true);
    expect(idle).toHaveLength(1);
  } finally {
    await f.remote.disconnect();
  }
});

test("a multipart reply can delay a pending resume probe", async () => {
  const f = probingClient({
    answer: (request) => (request.method === "probe" ? "none" : undefined),
  });
  const deadlines = captureTimers(1_500);
  try {
    await f.remote.connect();
    f.setInvoke(() => "none");
    const result = f.remote.client.setTheme("dark").catch((cause: unknown) => cause);
    const command = f.channel.requests.at(-1)!;
    const check = f.remote.confirmEventStream();
    const probe = f.channel.requests.at(-1)!;
    const socket = f.channel.sockets[0]!;
    socket.send({ type: "result_part", id: command.id }, "nu");
    await new Promise((resolve) => setTimeout(resolve, 0));
    deadlines[0]!();
    expect(f.remote.readState().status).toBe("connected");
    socket.send({ type: "result", id: command.id }, "ll");
    socket.send({ type: "result", id: probe.id }, "null");
    expect(await check).toBe(true);
    expect(await result).toBeUndefined();
  } finally {
    await f.remote.disconnect();
  }
});

test("a probe queued behind a large upload gets the channel silence budget", async () => {
  const f = probingClient({
    answer: (request) => (request.method === "probe" ? "none" : undefined),
  });
  const shortTimers = captureTimers(350, 700, 1_000, 1_500, 5_000);
  try {
    await f.remote.connect();
    f.setInvoke(() => "none");
    const command = f.remote.client
      .taskCreate(
        { workspaceId: "workspace-1" },
        { title: "Upload", issueType: "task", priority: 2, description: "a".repeat(300_000) },
      )
      .catch((cause: unknown) => cause);
    const sending = f.channel.requests.at(-1)!;
    expect(sending.method).toBe("invoke");
    const check = f.remote.confirmEventStream();
    expect(shortTimers).toHaveLength(0);
    const socket = f.channel.sockets[0]!;
    socket.send({ type: "result", id: f.channel.requests.at(-1)!.id }, "null");
    expect(await check).toBe(true);
    socket.send({ type: "error", id: sending.id, error: refused("function_unavailable") });
    expect(await command).toMatchObject({ failure: { code: "function_unavailable" } });
    expect(f.remote.readState().status).toBe("connected");
  } finally {
    await f.remote.disconnect();
  }
});

test("a replaced probe cannot fail the new channel", async () => {
  const f = probingClient({
    answer: (request) => (request.method === "probe" ? "none" : undefined),
  });
  try {
    await f.remote.connect();
    const old = f.remote.confirmEventStream();
    await f.remote.retry();
    expect(await old).toBe(false);
    expect(f.remote.readState().status).toBe("connected");
    expect(f.connections()).toBe(2);
  } finally {
    await f.remote.disconnect();
  }
});

test("a stream check needs a channel message after a pause", async () => {
  const f = fixture();
  const windows: Array<{ delay: number; fire: () => void }> = [];
  const originalTimer = globalThis.setTimeout;
  const timers = spyOnSetTimeout((callback, delay, ...args) => {
    if (delay !== undefined && delay >= 2_000 && delay <= 17_000)
      windows.push({ delay, fire: () => callback(...args) });
    return originalTimer(callback, delay, ...args);
  });
  const remote = f.client();
  try {
    await remote.connect();
    const alive = remote.confirmEventStream();
    f.channel.sockets[0]!.send({ type: "heartbeat" });
    expect(await alive).toBe(true);

    const silent = remote.confirmEventStream();
    windows.at(-1)!.fire();
    expect(await silent).toBe(false);
  } finally {
    timers.mockRestore();
    await remote.disconnect();
  }
});

test("a stream check without a connection cannot prove the channel", async () => {
  const f = fixture();
  const remote = f.client();
  expect(await remote.confirmEventStream()).toBe(false);
});

test("a result of another shape fails as a protocol mismatch and keeps the connection", async () => {
  const f = fixture();
  f.setInvoke(() => ({ result: { unexpected: true } }));
  const remote = f.client();
  try {
    await remote.connect();
    await expect(remote.client.customAgentRoleList()).rejects.toMatchObject({
      failure: { code: "invalid_protocol" },
    });
    expect(remote.readState().status).toBe("connected");
  } finally {
    await remote.disconnect();
  }
});

test("runs a command that starts while the channel opens on that channel", async () => {
  const f = fixture();
  f.setInvoke((command, args) =>
    command === "workspace_update_sidebar_session_grouping"
      ? { result: args.grouping }
      : { result: null },
  );
  const handshake = Promise.withResolvers<void>();
  const opening = Promise.withResolvers<void>();
  const openSocket = f.transport.openSocket;
  f.transport.openSocket = async (...args) => {
    opening.resolve();
    await handshake.promise;
    return openSocket(...args);
  };
  const remote = createRemoteHostClient("http://host.example", hello, f.transport, async () => {});
  try {
    const connection = remote.connect();
    await opening.promise;
    // The admission exists, but the channel is still in its handshake.
    const reply = remote.client.workspaceUpdateSidebarSessionGrouping("none");
    handshake.resolve();
    await connection;
    expect(await reply).toBe("none");
    expect(remote.readState().status).toBe("connected");
    expect(f.connections()).toBe(1);
  } finally {
    handshake.resolve();
    await remote.disconnect();
  }
});

test("a task subscription waits for a late host answer and keeps the connection", async () => {
  const opening = Promise.withResolvers<() => void>();
  const f = fixture([], {
    initialTaskFrames: () => [],
    answer: (request, socket) => {
      if (request.method !== "task_events.subscribe") return undefined;
      opening.resolve(() =>
        socket.send(
          { type: "result", id: request.id },
          JSON.stringify({ subscriptionId: crypto.randomUUID(), replayBoundary: f.boundary }),
        ),
      );
      return "none";
    },
  });
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const deadlines = new Map<ReturnType<typeof setTimeout>, () => void>();
  const timers = spyOnSetTimeout((callback, delay, ...args) => {
    const timer = nativeSetTimeout(callback, delay, ...args);
    if (delay === 10_000) deadlines.set(timer, () => callback(...args));
    return timer;
  });
  const clears = spyOnClearTimeout((timer) => {
    if (timer !== undefined) deadlines.delete(timer);
    nativeClearTimeout(timer);
  });
  const remote = createRemoteHostClient("https://host.example", hello, f.transport, async () => {});
  try {
    await remote.connect();
    const subscription = remote.subscribeTaskStream({ cursor: null }, () => {});
    // A large reply ahead of the answer can hold it back. Only a silent channel is lost.
    const answer = await opening.promise;
    for (const expire of deadlines.values()) expire();
    answer();

    const handle = await subscription;
    expect(remote.readState().status).toBe("connected");
    await handle.unsubscribe();
  } finally {
    timers.mockRestore();
    clears.mockRestore();
    await remote.disconnect();
  }
});
