import { describe, expect, test } from "bun:test";
import {
  decodeTerminalProtocolFrame,
  encodeTerminalProtocolFrame,
  TERMINAL_PROTOCOL_MAX_COLUMNS,
  TERMINAL_PROTOCOL_MAX_INPUT_BYTES,
  TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES,
  TERMINAL_PROTOCOL_MAX_ROWS,
  TERMINAL_PROTOCOL_VERSION,
  terminalClientMessageSchema,
  terminalServerMessageSchema,
  isTerminalClientMessage,
  type TerminalProtocolMessage,
} from "./terminal-protocol";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

const inputMessage = {
  version: TERMINAL_PROTOCOL_VERSION,
  type: "input" as const,
  runnerId: RUNNER_ID,
  terminalId: "terminal-1",
};

describe("terminal protocol", () => {
  test("round trips activity metadata without terminal output", () => {
    const messages: TerminalProtocolMessage[] = [
      { version: TERMINAL_PROTOCOL_VERSION, type: "observe_activity" },
      { version: TERMINAL_PROTOCOL_VERSION, type: "unobserve_activity" },
      { version: TERMINAL_PROTOCOL_VERSION, type: "activity_snapshot_start" },
      {
        version: TERMINAL_PROTOCOL_VERSION,
        type: "activity_updated",
        runnerId: RUNNER_ID,
        activity: {
          command: "bun run dev --port 3000",
          summary: {
            terminalId: "dev-1",
            label: "Web app",
            initialWorkingDir: "/repo/worktree",
            createdAt: "2026-10-04T12:00:00.000Z",
            lifecycle: "running",
            exit: null,
            startedBy: "user",
            context: { workspaceId: "repo", taskId: "task-1" },
          },
        },
      },
      { version: TERMINAL_PROTOCOL_VERSION, type: "activity_snapshot_end" },
      {
        version: TERMINAL_PROTOCOL_VERSION,
        type: "activity_removed",
        runnerId: RUNNER_ID,
        terminalId: "dev-1",
      },
    ];
    for (const message of messages) {
      const decoded = decodeTerminalProtocolFrame(
        encodeTerminalProtocolFrame({ message, payload: new Uint8Array() }),
      );
      expect(decoded.message).toEqual(message);
      expect(decoded.payload.byteLength).toBe(0);
      expect(isTerminalClientMessage(decoded.message)).toBe(
        message.type === "observe_activity" || message.type === "unobserve_activity",
      );
      expect(() => encodeTerminalProtocolFrame({ message, payload: new Uint8Array([1]) })).toThrow(
        "does not accept a binary payload",
      );
    }
  });

  test("round trips binary input at the exact input limit", () => {
    const payload = new Uint8Array(TERMINAL_PROTOCOL_MAX_INPUT_BYTES);
    const decoded = decodeTerminalProtocolFrame(
      encodeTerminalProtocolFrame({ message: inputMessage, payload }),
    );
    expect(decoded.message).toEqual(inputMessage);
    expect(decoded.payload.byteLength).toBe(TERMINAL_PROTOCOL_MAX_INPUT_BYTES);
  });

  test("rejects input one byte above the limit", () => {
    expect(() =>
      encodeTerminalProtocolFrame({
        message: inputMessage,
        payload: new Uint8Array(TERMINAL_PROTOCOL_MAX_INPUT_BYTES + 1),
      }),
    ).toThrow("64 KiB");
  });

  test("accepts exact grid maxima and rejects maximum plus one", () => {
    const base = {
      version: TERMINAL_PROTOCOL_VERSION,
      type: "resize",
      runnerId: RUNNER_ID,
      terminalId: "terminal-1",
    };
    expect(
      terminalClientMessageSchema.parse({
        ...base,
        columns: TERMINAL_PROTOCOL_MAX_COLUMNS,
        rows: TERMINAL_PROTOCOL_MAX_ROWS,
      }),
    ).toBeDefined();
    expect(() =>
      terminalClientMessageSchema.parse({
        ...base,
        columns: TERMINAL_PROTOCOL_MAX_COLUMNS + 1,
        rows: TERMINAL_PROTOCOL_MAX_ROWS,
      }),
    ).toThrow();
  });

  test("compiled output retains the sequence validation message and field path", () => {
    const result = terminalServerMessageSchema.safeParse({
      version: TERMINAL_PROTOCOL_VERSION,
      type: "output",
      runnerId: RUNNER_ID,
      terminalId: "terminal-1",
      sequenceStart: 2,
      sequenceEnd: 2,
      replay: false,
    });
    expect(result.success).toBe(false);
    if (result.success) throw new Error("Expected output sequence validation to fail.");
    expect(result.error.issues).toEqual([
      {
        code: "custom",
        message: "sequenceEnd must be greater than sequenceStart",
        path: ["sequenceEnd"],
      },
    ]);
  });

  test("names the runner of each terminal list subscription and terminal frame", () => {
    const filter = { kind: "task", workspaceId: "workspace-1", taskId: "task-1" };
    const observe = {
      version: TERMINAL_PROTOCOL_VERSION,
      type: "observe_list",
      subscriptionId: "s1",
    };
    expect(() => terminalClientMessageSchema.parse({ ...observe, filter })).toThrow();
    expect(terminalClientMessageSchema.parse({ ...observe, runnerId: RUNNER_ID, filter })).toEqual({
      ...observe,
      runnerId: RUNNER_ID,
      filter,
    });
    const attach = {
      version: TERMINAL_PROTOCOL_VERSION,
      type: "attach",
      terminalId: "terminal-1",
      lastConsumedSequence: null,
    };
    expect(() => terminalClientMessageSchema.parse(attach)).toThrow();
    expect(() => terminalClientMessageSchema.parse({ ...attach, runnerId: "runner-1" })).toThrow();
    const lifecycle = {
      version: TERMINAL_PROTOCOL_VERSION,
      type: "lifecycle",
      terminalId: "terminal-1",
      lifecycle: "running",
    };
    expect(() => terminalServerMessageSchema.parse(lifecycle)).toThrow();
    expect(terminalServerMessageSchema.parse({ ...lifecycle, runnerId: RUNNER_ID })).toBeDefined();
  });

  test("a terminal protocol error names both its runner and terminal, or neither", () => {
    const failure = { code: "terminal_not_found", message: "Terminal is gone." };
    const base = { version: TERMINAL_PROTOCOL_VERSION, type: "protocol_error", failure };
    expect(terminalServerMessageSchema.parse(base)).toEqual(base);
    expect(
      terminalServerMessageSchema.parse({ ...base, runnerId: RUNNER_ID, terminalId: "terminal-1" }),
    ).toBeDefined();
    expect(() => terminalServerMessageSchema.parse({ ...base, terminalId: "terminal-1" })).toThrow(
      "names both the runner and the terminal",
    );
    expect(() => terminalServerMessageSchema.parse({ ...base, runnerId: RUNNER_ID })).toThrow(
      "names both the runner and the terminal",
    );
  });

  test("rejects malformed discriminants and wrong versions", () => {
    expect(() =>
      terminalClientMessageSchema.parse({
        version: TERMINAL_PROTOCOL_VERSION,
        type: "unknown",
        terminalId: "x",
      }),
    ).toThrow();
    expect(() =>
      terminalClientMessageSchema.parse({
        version: 1,
        type: "attach",
        runnerId: RUNNER_ID,
        terminalId: "x",
        lastConsumedSequence: null,
      }),
    ).toThrow();
  });

  test("round trips host-owned snapshot and live terminal titles", () => {
    const snapshot = {
      version: TERMINAL_PROTOCOL_VERSION,
      type: "snapshot" as const,
      runnerId: RUNNER_ID,
      terminalId: "terminal-1",
      earliestRetainedSequence: 0,
      snapshotSequenceEnd: 0,
      lifecycle: "running" as const,
      title: "~/projects/openducktor",
      complete: true,
    };
    const title = {
      version: TERMINAL_PROTOCOL_VERSION,
      type: "title" as const,
      runnerId: RUNNER_ID,
      terminalId: "terminal-1",
      title: "pnpm run dev",
    };

    expect(
      decodeTerminalProtocolFrame(
        encodeTerminalProtocolFrame({ message: snapshot, payload: new Uint8Array() }),
      ).message,
    ).toEqual(snapshot);
    expect(
      decodeTerminalProtocolFrame(
        encodeTerminalProtocolFrame({ message: title, payload: new Uint8Array() }),
      ).message,
    ).toEqual(title);
  });

  test("round trips a screen restore with its terminal grid", () => {
    const message = {
      version: TERMINAL_PROTOCOL_VERSION,
      type: "screen_restore" as const,
      runnerId: RUNNER_ID,
      terminalId: "terminal-1",
      sequenceEnd: 2_097_152,
      columns: 120,
      rows: 40,
      precedingJoinState: 2,
    };
    const payload = new TextEncoder().encode("\u001b[?1049h\u001b[Hcurrent screen");
    const decoded = decodeTerminalProtocolFrame(encodeTerminalProtocolFrame({ message, payload }));
    expect(decoded).toEqual({ message, payload });
    expect(() => encodeTerminalProtocolFrame({ message, payload: new Uint8Array() })).toThrow(
      "requires a non-empty binary payload",
    );
  });

  test("rejects an invalid restore grid and the previous protocol version", () => {
    const restore = {
      version: TERMINAL_PROTOCOL_VERSION,
      type: "screen_restore",
      runnerId: RUNNER_ID,
      terminalId: "terminal-1",
      sequenceEnd: 1,
      columns: TERMINAL_PROTOCOL_MAX_COLUMNS,
      rows: TERMINAL_PROTOCOL_MAX_ROWS,
      precedingJoinState: 0,
    };
    expect(() =>
      terminalServerMessageSchema.parse({ ...restore, columns: restore.columns + 1 }),
    ).toThrow();
    expect(() =>
      terminalServerMessageSchema.parse({ ...restore, precedingJoinState: 0.5 }),
    ).toThrow();
    expect(() => terminalServerMessageSchema.parse({ ...restore, version: 1 })).toThrow();
  });

  test("carries a full large TUI screen in one restore frame", () => {
    const message = {
      version: TERMINAL_PROTOCOL_VERSION,
      type: "screen_restore" as const,
      runnerId: RUNNER_ID,
      terminalId: "terminal-1",
      sequenceEnd: 1,
      columns: 500,
      rows: 300,
      precedingJoinState: 0,
    };
    const payload = new Uint8Array(2 * 1024 * 1024);
    payload.fill(65);
    const decoded = decodeTerminalProtocolFrame(encodeTerminalProtocolFrame({ message, payload }));
    expect(decoded.message).toEqual(message);
    expect(decoded.payload).toEqual(payload);
  });

  test("rejects truncated, oversized, and mismatched frames before payload use", () => {
    expect(() => decodeTerminalProtocolFrame(new Uint8Array(3))).toThrow("header length");
    expect(() =>
      decodeTerminalProtocolFrame(new Uint8Array(TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES + 1)),
    ).toThrow("8 MiB");
    const encoded = encodeTerminalProtocolFrame({
      message: inputMessage,
      payload: new Uint8Array([1]),
    });
    expect(() => decodeTerminalProtocolFrame(encoded.subarray(0, encoded.length - 1))).toThrow(
      "payload length",
    );
  });
});
