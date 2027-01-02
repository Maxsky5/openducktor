import { createSessionFoldersTestDouble } from "../../../host/src/test-support/session-folders";
import { describe, expect, test } from "bun:test";
import {
  decodeTerminalProtocolFrame,
  encodeTerminalProtocolFrame,
  TERMINAL_PROTOCOL_MAX_HEADER_BYTES,
  TERMINAL_PROTOCOL_MAX_INPUT_BYTES,
  TERMINAL_PROTOCOL_VERSION,
} from "@openducktor/contracts";
import {
  createTerminalService,
  createTerminalClientSession,
  type FilesystemPort,
  type GitPort,
  type TerminalPtyPort,
  TerminalServiceError,
} from "@openducktor/host";
import { createInMemoryProcessStartAdmission } from "../../../host/src/test-support/in-memory-process-start-admission";
import { TEST_RUNNER_ID } from "../../../host/src/test-support/runner-id";
import { Effect } from "effect";
import { createSocketData, terminalWebSocketHandler } from "./terminal-websocket-handler";

type TerminalWebSocketService = Parameters<
  typeof createTerminalClientSession
>[0]["terminalService"];
const unexpectedTerminalOperation = (operation: string): Effect.Effect<never> =>
  Effect.die(new Error(`Unexpected terminal service operation: ${operation}`));

const createTerminalServiceFixture = (
  overrides: Partial<TerminalWebSocketService> = {},
): TerminalWebSocketService => ({
  acknowledge: () => unexpectedTerminalOperation("acknowledge"),
  attach: () => unexpectedTerminalOperation("attach"),
  detach: () => unexpectedTerminalOperation("detach"),
  resize: () => unexpectedTerminalOperation("resize"),
  write: () => unexpectedTerminalOperation("write"),
  observeActivity: () => unexpectedTerminalOperation("observeActivity"),
  observeList: () => unexpectedTerminalOperation("observeList"),
  ...overrides,
});

const makeSocket = (
  terminalService: TerminalWebSocketService,
  sendStatus?: (frame: Uint8Array) => number,
) => {
  const sent: Uint8Array[] = [];
  const compressed: boolean[] = [];
  const closed: Array<[number, string]> = [];
  const socketClosed = Promise.withResolvers<void>();
  const socket = {
    data: createSocketData({
      connectionId: "connection-1",
      openTerminalSession: (send) =>
        createTerminalClientSession({ clientId: "browser:connection-1", terminalService, send }),
      logger: {
        error: () => Effect.void,
        info: () => Effect.void,
        success: () => Effect.void,
      },
      onBackgroundFailure: () => undefined,
    }),
    send: (frame: Uint8Array, compress = false) => {
      sent.push(frame);
      compressed.push(compress);
      return sendStatus?.(frame) ?? frame.byteLength;
    },
    close: (code: number, reason: string) => {
      closed.push([code, reason]);
      socketClosed.resolve();
    },
    bufferedAmount: () => 0,
  };
  return { socket, sent, compressed, closed, socketClosed: socketClosed.promise };
};

type TestSocket = ReturnType<typeof makeSocket>["socket"];

const sendMessage = (
  socket: TestSocket,
  message: Parameters<typeof encodeTerminalProtocolFrame>[0]["message"],
  payload = new Uint8Array(),
): void =>
  terminalWebSocketHandler.message(
    socket,
    Buffer.from(encodeTerminalProtocolFrame({ message, payload })),
  );

const sendAttach = (socket: TestSocket, terminalId: string): void =>
  sendMessage(socket, {
    version: TERMINAL_PROTOCOL_VERSION,
    runnerId: TEST_RUNNER_ID,
    type: "attach",
    terminalId,
    lastConsumedSequence: null,
  });

describe("terminalWebSocketHandler", () => {
  test("observes metadata without terminal attachments and releases observers on disconnect", async () => {
    let stopped = 0;
    const service = createTerminalServiceFixture({
      observeActivity: (listener) =>
        Effect.sync(() => {
          listener({ version: TERMINAL_PROTOCOL_VERSION, type: "activity_snapshot_start" });
          listener({ version: TERMINAL_PROTOCOL_VERSION, type: "activity_snapshot_end" });
          return () => {
            stopped += 1;
          };
        }),
    });
    const harness = makeSocket(service);
    const send = (type: "observe_activity" | "unobserve_activity") =>
      sendMessage(harness.socket, { version: TERMINAL_PROTOCOL_VERSION, type });
    send("observe_activity");
    await Bun.sleep(0);
    expect(harness.sent.map((frame) => decodeTerminalProtocolFrame(frame).message.type)).toEqual([
      "activity_snapshot_start",
      "activity_snapshot_end",
    ]);
    expect(harness.closed).toEqual([]);
    send("unobserve_activity");
    await Bun.sleep(0);
    expect(stopped).toBe(1);
    send("observe_activity");
    await Bun.sleep(0);
    terminalWebSocketHandler.close(harness.socket);
    await Bun.sleep(0);
    expect(stopped).toBe(2);
  });

  test("compresses only replayed output from 1 KiB, also after it waited for the socket", async () => {
    const outputs = [
      { size: 100, replay: true },
      { size: 1024, replay: true },
      { size: 64 * 1024, replay: false },
      { size: 64 * 1024, replay: true },
      { size: 1, replay: false },
    ];
    const service = createTerminalServiceFixture({
      attach: (input) =>
        Effect.sync(() => {
          let sequence = 0;
          for (const { size, replay } of outputs) {
            input.sink(
              {
                version: TERMINAL_PROTOCOL_VERSION,
                runnerId: TEST_RUNNER_ID,
                type: "output",
                terminalId: input.terminalId,
                sequenceStart: sequence,
                sequenceEnd: sequence + size,
                replay,
              },
              new Uint8Array(size),
            );
            sequence += size;
          }
        }),
    });
    const harness = makeSocket(service, () => -1);
    sendAttach(harness.socket, "terminal-1");
    await Bun.sleep(0);
    for (let frame = 1; frame < outputs.length; frame += 1)
      terminalWebSocketHandler.drain(harness.socket);
    expect(harness.compressed).toEqual([false, true, false, true, false]);
  });

  test("paces concurrent large restores while the socket is backpressured", async () => {
    const payload = new Uint8Array(6 * 1024 * 1024).fill(65);
    const { promise: firstReady, resolve: releaseFirst } = Promise.withResolvers<void>();
    const { promise: firstStarted, resolve: markFirstStarted } = Promise.withResolvers<void>();
    let attachCount = 0;
    const service = createTerminalServiceFixture({
      attach: (input) =>
        Effect.promise(async () => {
          attachCount += 1;
          if (attachCount === 1) {
            markFirstStarted();
            await firstReady;
          }
          input.sink(
            {
              version: TERMINAL_PROTOCOL_VERSION,
              runnerId: TEST_RUNNER_ID,
              type: "screen_restore",
              terminalId: input.terminalId,
              sequenceEnd: 1,
              columns: 500,
              rows: 300,
              precedingJoinState: 0,
            },
            payload,
          );
        }),
    });
    const harness = makeSocket(service, () => -1);
    for (const terminalId of ["terminal-1", "terminal-2", "terminal-3"]) {
      sendAttach(harness.socket, terminalId);
    }
    await firstStarted;
    expect(harness.sent).toEqual([]);
    releaseFirst();
    await Bun.sleep(0);
    expect(harness.sent).toHaveLength(1);
    expect(decodeTerminalProtocolFrame(harness.sent[0] ?? new Uint8Array()).payload).toEqual(
      payload,
    );
    expect(harness.closed).toEqual([]);
    for (let index = 2; index <= 3; index += 1) {
      terminalWebSocketHandler.drain(harness.socket);
      await Bun.sleep(0);
      expect(harness.sent).toHaveLength(index);
      expect(harness.closed).toEqual([]);
    }
    expect(
      harness.sent.map((frame) => {
        const { message } = decodeTerminalProtocolFrame(frame);
        return "terminalId" in message ? message.terminalId : undefined;
      }),
    ).toEqual(["terminal-1", "terminal-2", "terminal-3"]);
  });

  test("stops an attach waiting for socket drain when the connection closes", async () => {
    const attached: string[] = [];
    const detached: string[] = [];
    const payload = new Uint8Array(2 * 1024 * 1024);
    const service = createTerminalServiceFixture({
      attach: (input) =>
        Effect.sync(() => {
          attached.push(input.terminalId);
          input.sink(
            {
              version: TERMINAL_PROTOCOL_VERSION,
              runnerId: TEST_RUNNER_ID,
              type: "screen_restore",
              terminalId: input.terminalId,
              sequenceEnd: 1,
              columns: 80,
              rows: 24,
              precedingJoinState: 0,
            },
            payload,
          );
        }),
      detach: (terminalId) => Effect.sync(() => detached.push(terminalId)),
    });
    const harness = makeSocket(service, () => -1);
    for (const terminalId of ["terminal-1", "terminal-2"]) {
      sendAttach(harness.socket, terminalId);
    }
    await Bun.sleep(0);
    expect(attached).toEqual(["terminal-1"]);
    terminalWebSocketHandler.close(harness.socket);
    await Bun.sleep(0);
    expect(attached).toEqual(["terminal-1"]);
    expect(detached).toEqual(["terminal-1"]);
  });

  test("handles input on an attached terminal while another attach waits for drain", async () => {
    const operations: string[] = [];
    const payload = new Uint8Array(2 * 1024 * 1024);
    const service = createTerminalServiceFixture({
      attach: (input) =>
        Effect.sync(() => {
          operations.push(`attach:${input.terminalId}`);
          input.sink(
            {
              version: TERMINAL_PROTOCOL_VERSION,
              runnerId: TEST_RUNNER_ID,
              type: "screen_restore",
              terminalId: input.terminalId,
              sequenceEnd: 1,
              columns: 80,
              rows: 24,
              precedingJoinState: 0,
            },
            payload,
          );
        }),
      write: (terminalId) =>
        Effect.sync(() => {
          operations.push(`write:${terminalId}`);
        }),
    });
    const harness = makeSocket(service, () => -1);
    sendAttach(harness.socket, "terminal-1");
    await Bun.sleep(0);
    sendAttach(harness.socket, "terminal-2");
    sendMessage(
      harness.socket,
      {
        version: TERMINAL_PROTOCOL_VERSION,
        runnerId: TEST_RUNNER_ID,
        type: "input",
        terminalId: "terminal-1",
      },
      new Uint8Array([65]),
    );
    await Bun.sleep(0);
    expect(operations).toEqual(["attach:terminal-1", "write:terminal-1"]);
    terminalWebSocketHandler.drain(harness.socket);
    await Bun.sleep(0);
    expect(operations).toEqual(["attach:terminal-1", "write:terminal-1", "attach:terminal-2"]);
  });

  test("a failed socket send detaches the terminal and ignores later runner messages", async () => {
    const detached = Promise.withResolvers<string>();
    const service = createTerminalServiceFixture({
      attach: ({ sink, terminalId }) =>
        Effect.sync(() => {
          const removal = {
            type: "activity_removed",
            version: TERMINAL_PROTOCOL_VERSION,
            runnerId: TEST_RUNNER_ID,
            terminalId,
          } as const;
          sink(removal, new Uint8Array());
          sink(removal, new Uint8Array());
        }),
      detach: (id) => Effect.sync(() => detached.resolve(id)),
    });
    const harness = makeSocket(service, () => 0);
    sendAttach(harness.socket, "terminal-1");
    expect(await detached.promise).toBe("terminal-1");
    expect(harness.sent).toHaveLength(1);
    expect(harness.closed).toEqual([[1011, "Terminal connection could not send data."]]);
  });

  test("multiplexes attach, input, resize, ACK, and detach by opaque terminal id", async () => {
    const operations: string[] = [];
    const service = createTerminalServiceFixture({
      attach: (input: Parameters<TerminalWebSocketService["attach"]>[0]) =>
        Effect.sync(() => {
          operations.push(`attach:${input.terminalId}:${input.attachmentId}`);
          input.sink(
            {
              version: TERMINAL_PROTOCOL_VERSION,
              runnerId: TEST_RUNNER_ID,
              type: "snapshot",
              terminalId: input.terminalId,
              earliestRetainedSequence: 0,
              snapshotSequenceEnd: 0,
              lifecycle: "running",
              title: "~/repo",
              complete: true,
            },
            new Uint8Array(),
          );
        }),
      write: (terminalId: string, payload: Uint8Array) =>
        Effect.sync(() => operations.push(`write:${terminalId}:${payload[0]}`)),
      resize: (terminalId: string, grid: { columns: number; rows: number }) =>
        Effect.sync(() => operations.push(`resize:${terminalId}:${grid.columns}x${grid.rows}`)),
      acknowledge: (terminalId: string, attachmentId: string, sequenceEnd: number) =>
        Effect.sync(() => operations.push(`ack:${terminalId}:${attachmentId}:${sequenceEnd}`)),
      detach: (terminalId: string, attachmentId: string) =>
        Effect.sync(() => operations.push(`detach:${terminalId}:${attachmentId}`)),
    });
    const harness = makeSocket(service);
    for (const terminalId of ["terminal-1", "terminal-2"]) {
      sendAttach(harness.socket, terminalId);
    }
    sendMessage(
      harness.socket,
      {
        version: TERMINAL_PROTOCOL_VERSION,
        runnerId: TEST_RUNNER_ID,
        type: "input",
        terminalId: "terminal-1",
      },
      new Uint8Array([65]),
    );
    sendMessage(harness.socket, {
      version: TERMINAL_PROTOCOL_VERSION,
      runnerId: TEST_RUNNER_ID,
      type: "resize",
      terminalId: "terminal-2",
      columns: 120,
      rows: 40,
    });
    sendMessage(harness.socket, {
      version: TERMINAL_PROTOCOL_VERSION,
      runnerId: TEST_RUNNER_ID,
      type: "ack",
      terminalId: "terminal-1",
      sequenceEnd: 0,
    });
    sendMessage(harness.socket, {
      version: TERMINAL_PROTOCOL_VERSION,
      runnerId: TEST_RUNNER_ID,
      type: "detach",
      terminalId: "terminal-2",
    });
    await Bun.sleep(0);

    expect(operations).toEqual([
      "attach:terminal-1:browser:connection-1:terminal-1",
      "attach:terminal-2:browser:connection-1:terminal-2",
      "write:terminal-1:65",
      "resize:terminal-2:120x40",
      "ack:terminal-1:browser:connection-1:terminal-1:0",
      "detach:terminal-2:browser:connection-1:terminal-2",
    ]);
    expect(
      harness.sent.map((frame) => {
        const { message } = decodeTerminalProtocolFrame(frame);
        return "terminalId" in message ? message.terminalId : undefined;
      }),
    ).toEqual(["terminal-1", "terminal-2"]);
  });

  test("preserves client frame order while attach is asynchronous", async () => {
    const operations: string[] = [];
    let attached = false;
    const { promise: attachBlocked, resolve: releaseAttach } = Promise.withResolvers<void>();
    const { promise: acknowledged, resolve: confirmAcknowledged } = Promise.withResolvers<void>();
    const terminalService = createTerminalServiceFixture({
      attach: () =>
        Effect.promise(async () => {
          await attachBlocked;
          attached = true;
          operations.push("attach");
        }),
      acknowledge: () =>
        Effect.sync(() => {
          operations.push(attached ? "ack" : "ack-before-attach");
          confirmAcknowledged();
        }),
    });
    const harness = makeSocket(terminalService);
    sendAttach(harness.socket, "terminal-1");
    sendMessage(harness.socket, {
      version: TERMINAL_PROTOCOL_VERSION,
      runnerId: TEST_RUNNER_ID,
      type: "ack",
      terminalId: "terminal-1",
      sequenceEnd: 0,
    });
    releaseAttach();
    await Effect.runPromise(Effect.promise(() => acknowledged).pipe(Effect.timeout("1 second")));

    expect(operations).toEqual(["attach", "ack"]);
  });

  test("reports unknown terminal ids and rejects oversized frames", async () => {
    const service = createTerminalServiceFixture({
      write: (terminalId: string) =>
        Effect.fail(
          new TerminalServiceError({
            code: "terminal_not_found",
            operation: "write",
            message: `Terminal not found: ${terminalId}`,
            terminalId,
          }),
        ),
    });
    const unknown = makeSocket(service);
    sendMessage(
      unknown.socket,
      {
        version: TERMINAL_PROTOCOL_VERSION,
        runnerId: TEST_RUNNER_ID,
        type: "input",
        terminalId: "missing",
      },
      new Uint8Array([1]),
    );
    await Bun.sleep(0);
    expect(decodeTerminalProtocolFrame(unknown.sent[0] ?? new Uint8Array()).message).toMatchObject({
      type: "protocol_error",
      terminalId: "missing",
      failure: { code: "terminal_not_found" },
    });

    const oversized = makeSocket(service);
    terminalWebSocketHandler.message(
      oversized.socket,
      Buffer.alloc(4 + TERMINAL_PROTOCOL_MAX_HEADER_BYTES + TERMINAL_PROTOCOL_MAX_INPUT_BYTES + 1),
    );
    expect(oversized.closed).toEqual([[1009, "Terminal client frame is too large."]]);
  });

  test("reports a stale attach from the real terminal service as forgotten", async () => {
    const unusedDependency = (operation: string): Effect.Effect<never> =>
      Effect.die(new Error(`Unexpected stale-attach dependency call: ${operation}`));
    const unusedSyncDependency = (operation: string): never => {
      throw new Error(`Unexpected stale-attach dependency call: ${operation}`);
    };
    const unusedFilesystem = {
      homeDirectory: () => unusedSyncDependency("homeDirectory"),
      canonicalize: () => unusedDependency("canonicalize"),
      readDirectory: () => unusedDependency("readDirectory"),
      readFileBytes: () => unusedDependency("readFileBytes"),
      readFileSnapshot: () => unusedDependency("readFileSnapshot"),
      replaceFileBytes: () => unusedDependency("replaceFileBytes"),
      stat: () => unusedDependency("stat"),
      exists: () => unusedDependency("exists"),
      join: () => unusedSyncDependency("join"),
      relative: () => unusedSyncDependency("relative"),
      parent: () => unusedSyncDependency("parent"),
      extension: () => unusedSyncDependency("extension"),
    } satisfies FilesystemPort;
    const unusedPtyPort = {
      start: () => unusedDependency("start"),
    } satisfies TerminalPtyPort;
    const service = await Effect.runPromise(
      createTerminalService({
        sessionFolders: createSessionFoldersTestDouble(),
        readRepoSettings: () => unusedDependency("readRepoSettings"),
        runnerId: TEST_RUNNER_ID,
        processStartAdmission: createInMemoryProcessStartAdmission(),
        filesystem: unusedFilesystem,
        // SAFETY: This test only attaches a missing terminal; it never resolves a launch target.
        git: {} as GitPort,
        taskWorktrees: { getTaskWorktree: () => unusedDependency("getTaskWorktree") },
        workspaceSessions: {
          settings: { getLocalRepoConfig: () => unusedDependency("getLocalRepoConfig") },
          store: { get: () => unusedDependency("getWorkspaceSession") },
        },
        ptyPort: unusedPtyPort,
        launchEnvironment: {
          shell: () => unusedDependency("shell"),
          command: () => unusedDependency("command"),
        },
        hostInstanceIdFactory: () => "host-1",
      }),
    );
    const harness = makeSocket(service);

    sendAttach(harness.socket, "missing");
    await Bun.sleep(0);

    expect(harness.sent).toHaveLength(1);
    expect(decodeTerminalProtocolFrame(harness.sent[0] ?? new Uint8Array()).message).toMatchObject({
      type: "protocol_error",
      terminalId: "missing",
      failure: { code: "terminal_forgotten" },
    });
  });

  test("closes instead of growing the outbound queue past its byte bound", async () => {
    const payload = new Uint8Array(700 * 1024);
    const service = createTerminalServiceFixture({
      attach: (input: Parameters<TerminalWebSocketService["attach"]>[0]) =>
        Effect.sync(() => {
          for (let index = 0; index < 24; index += 1) {
            input.sink(
              {
                version: TERMINAL_PROTOCOL_VERSION,
                runnerId: TEST_RUNNER_ID,
                type: "output",
                terminalId: input.terminalId,
                sequenceStart: index * payload.byteLength,
                sequenceEnd: (index + 1) * payload.byteLength,
                replay: false,
              },
              payload,
            );
          }
        }),
    });
    const harness = makeSocket(service, () => -1);
    sendAttach(harness.socket, "terminal-1");
    await harness.socketClosed;
    expect(harness.closed).toEqual([[1013, "Terminal outbound queue limit exceeded."]]);
  });
  test("rejects text and server-directed frames", () => {
    const harness = makeSocket(createTerminalServiceFixture({}));
    terminalWebSocketHandler.message(harness.socket, "text");
    expect(harness.closed[0]?.[0]).toBe(1003);

    const second = makeSocket(createTerminalServiceFixture({}));
    sendMessage(second.socket, {
      version: TERMINAL_PROTOCOL_VERSION,
      runnerId: TEST_RUNNER_ID,
      type: "terminal_forgotten",
      terminalId: "terminal-1",
    });
    expect(second.closed[0]?.[0]).toBe(1002);
  });
});
