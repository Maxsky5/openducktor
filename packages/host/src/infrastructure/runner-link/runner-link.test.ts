import { RUNNER_STREAM_COMMAND } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { openRunnerLinkEnd } from "./runner-end";
import { createRunnerSessionJournal } from "./runner-session-journal";
import { describe, expect, test } from "bun:test";
import {
  encodeHostChannelFrame,
  HOST_CHANNEL_RESULT_PART_BYTES,
  type HostCommandInputRecord,
} from "@openducktor/contracts";
import { HostChannelRequestError } from "@openducktor/contracts/channel";
import { HostValidationError } from "../../effect/host-errors";
import { hostCommandFailure } from "../../interface/router/host-invoke-failure";
import { createInMemoryLinkTransport } from "./in-memory-link-transport";
import type { HostChannelReply, RunnerLinkResponder } from "../../ports/runner-link-channel-port";
import { createRunnerLinkEnd } from "./runner-link-end";
import { acceptRunnerLink, connectRunnerLink } from "./runner-link-handshake";
import { openTestLinkEnds } from "../../test-support/test-runner-link";

type Invoke = (command: string, args: HostCommandInputRecord) => Promise<HostChannelReply>;

const responderOf = (invoke: Invoke): RunnerLinkResponder => ({
  invoke: (command, args) => invoke(command, args),
  isCancellable: () => false,
});

/** Opens a link. `hostEvents` and `journal` get the frames of the runner. */
const openLink = async ({
  serverInvoke = async () => ({ result: null }),
  runnerInvoke = async () => ({ result: null }),
}: {
  serverInvoke?: Invoke;
  runnerInvoke?: Invoke;
} = {}) => {
  const hostEvents: string[] = [];
  const journal: { cursor: number; body: string }[] = [];
  const ends = await openTestLinkEnds({
    serverResponder: responderOf(serverInvoke),
    runnerResponder: responderOf(runnerInvoke),
    onHostEvent: (body) => hostEvents.push(new TextDecoder().decode(body)),
    onHostEventBatch: (boundary) => hostEvents.push(`batch ${boundary}`),
    onJournalFrame: ({ cursor, body }) =>
      journal.push({ cursor, body: new TextDecoder().decode(body) }),
  });
  return { ...ends, hostEvents, journal };
};

describe("runner link", () => {
  test("each end runs the requests of the other end", async () => {
    const link = await openLink({
      serverInvoke: async (command, args) => ({
        result: { side: "server", command, args: JSON.stringify(args) },
      }),
      runnerInvoke: async (command, args) => ({
        result: { side: "runner", command, args: JSON.stringify(args) },
      }),
    });
    const [fromServer, fromRunner] = await Promise.all([
      link.server.request({ method: "invoke", command: "git_get_branches", args: { a: 1 } }),
      link.runner.request({ method: "invoke", command: "owner_read", args: { b: 2 } }),
    ]);
    expect(fromServer).toEqual({ side: "runner", command: "git_get_branches", args: '{"a":1}' });
    expect(fromRunner).toEqual({ side: "server", command: "owner_read", args: '{"b":2}' });
  });

  test("a large result arrives in parts and joins", async () => {
    const text = "x".repeat(HOST_CHANNEL_RESULT_PART_BYTES * 2 + 17);
    const link = await openLink({ runnerInvoke: async () => ({ result: { text } }) });
    expect(await link.server.request({ method: "invoke", command: "big", args: {} })).toEqual({
      text,
    });
  });

  test("a runner failure keeps its error response", async () => {
    const link = await openLink({
      runnerInvoke: async () =>
        hostCommandFailure(new HostValidationError({ message: "The branch is gone." })),
    });
    const failure = await link.server
      .request({ method: "invoke", command: "git_switch_branch", args: {} })
      .catch((cause: unknown) => cause);
    if (!(failure instanceof HostChannelRequestError)) throw new Error("Expected a runner error.");
    expect(failure.error).toEqual({ kind: "host", response: { message: "The branch is gone." } });
  });

  test("the server refuses requests of a runner before its hello", async () => {
    const [serverTransport, runnerTransport] = createInMemoryLinkTransport();
    acceptRunnerLink({
      transport: serverTransport,
      responder: responderOf(async () => ({ result: "ran" })),
      reportFailure: () => {},
      onHostEvent: () => {},
      onHostEventBatch: () => {},
      onJournalFrame: () => {},
    });
    const end = createRunnerLinkEnd({
      transport: runnerTransport,
      responder: responderOf(async () => ({ result: null })),
      refusal: () => null,
      control: () => ({ result: null }),
      reportFailure: () => {},
    });
    const failure = await end
      .request({ method: "invoke", command: "owner_read", args: {} })
      .catch((cause: unknown) => cause);
    if (!(failure instanceof Error)) throw new Error("Expected a refusal.");
    expect(failure.message).toContain("before runner.hello");
  });

  test("a legacy welcome omits only the caller fields added with delegation", async () => {
    const [server, runner] = createInMemoryLinkTransport();
    const seen: HostCommandInputRecord[] = [];
    const peer = createRunnerLinkEnd({
      transport: server,
      responder: responderOf(async (_, args) => {
        seen.push(args);
        return { result: null };
      }),
      refusal: () => null,
      control: () => ({ result: { protocolVersion: 1, optionalCapabilities: [] } }),
      reportFailure: () => {},
    });
    const end = await connectRunnerLink({
      transport: runner,
      runnerId: "5a6eb31f-021b-4c0c-8550-b3fa90f06aa0",
      appVersion: "test",
      responder: responderOf(async () => ({ result: null })),
      reportFailure: () => {},
    });
    const caller = {
      runnerId: "5a6eb31f-021b-4c0c-8550-b3fa90f06aa0",
      runtimeKind: "codex",
      nativeCaller: { runtime: "codex", runtimeSessionId: "parent" },
      sessionChain: ["parent"],
      end: "root",
    };
    for (const toolName of [
      "odt_create_task",
      "odt_update_task",
      "odt_set_pull_request",
      "odt_apply_workflow_event",
    ]) {
      await end.request({
        method: "invoke",
        command: "mcp.toolInvoke",
        args: { toolName, workspaceId: "repo", caller, body: { workspaceId: "repo" } },
      });
    }
    const rejected = { rejected: { message: "Unknown caller", details: {}, issues: [] } };
    await end.request({
      method: "invoke",
      command: "mcp.toolInvoke",
      args: { toolName: "odt_update_task", workspaceId: "repo", caller: rejected, body: {} },
    });
    expect(seen.map((entry) => entry.caller)).toEqual([null, null, null, caller, rejected]);
    peer.close(new Error("Test complete"));
  });

  test("the runner refuses work until it verifies the server welcome", async () => {
    const [server, runner] = createInMemoryLinkTransport();
    const serverId = crypto.randomUUID();
    const requests: string[] = [];
    const responder = responderOf(async (command) => {
      requests.push(command);
      return { result: "ok" };
    });
    const peer = createRunnerLinkEnd({
      transport: server,
      responder,
      refusal: () => null,
      control: () => ({ result: { protocolVersion: 1, optionalCapabilities: [], serverId } }),
      reportFailure: () => {},
    });
    const early = peer
      .request({ method: "invoke", command: "git_get_branches", args: {} })
      .catch((cause: unknown) => cause);
    const opened = await openRunnerLinkEnd(
      runner,
      { runnerId: crypto.randomUUID(), appVersion: "test", serverId },
      () => responder,
      () => {},
    );
    try {
      expect(await early).toMatchObject({
        error: { kind: "refused", failure: { code: "invalid_protocol" } },
      });
      expect(requests).toEqual([]);
      expect(await peer.request({ method: "invoke", command: "runner.ping", args: {} })).toBe("ok");
      expect(requests).toEqual(["runner.ping"]);
    } finally {
      opened.close();
    }
  });

  test("a failed transfer releases its slot without a reset overtaking the request error", async () => {
    const [server, runner] = createInMemoryLinkTransport();
    const frames: string[] = [];
    const responder = responderOf(async () => ({ result: null }));
    const accepted = acceptRunnerLink({
      transport: server,
      responder,
      reportFailure: () => {},
      onHostEvent: () => {},
      onHostEventBatch: () => {},
      onJournalFrame: () => {},
      onStream: (header) => frames.push(header.type),
    });
    const runnerId = crypto.randomUUID();
    const opened = await openRunnerLinkEnd(
      runner,
      { runnerId, appVersion: "test" },
      () => ({
        ...responder,
        stream: async () =>
          hostCommandFailure(new HostValidationError({ message: "Preview is unavailable." })),
      }),
      () => {},
    );
    const args = {
      runnerId,
      streamId: crypto.randomUUID(),
      resource: { purpose: "preview", path: "picture" },
    };
    const transfer = () =>
      accepted.end.request({ method: "invoke", command: RUNNER_STREAM_COMMAND, args });
    try {
      await expect(transfer()).rejects.toThrow("Preview is unavailable.");
      expect(frames).toEqual(["open"]);
      await expect(transfer()).rejects.toThrow("Preview is unavailable.");
      expect(frames).toEqual(["open", "open"]);
    } finally {
      opened.close();
    }
  });

  test("a version 1 server without durable replay sees only link-relative cursors", async () => {
    const [server, runner] = createInMemoryLinkTransport();
    const seen: { cursor: number; body: string }[] = [];
    const responder = responderOf(async () => ({ result: null }));
    const accepted = acceptRunnerLink({
      transport: server,
      responder,
      reportFailure: () => {},
      onHostEvent: () => {},
      onHostEventBatch: () => {},
      onJournalFrame: ({ cursor, body }) =>
        seen.push({ cursor, body: new TextDecoder().decode(body) }),
    });
    const durable = createRunnerSessionJournal({
      lastCursor: () => Effect.succeed(24),
      append: () => Effect.die("An old peer must not advance durable cursors."),
      prune: () => Effect.die("An old peer must not confirm saved facts."),
      readAfter: () => Effect.die("An old peer must not receive saved facts."),
    });
    const runnerId = crypto.randomUUID();
    const opened = await openRunnerLinkEnd(
      runner,
      { runnerId, appVersion: "test" },
      () => responder,
      () => {},
      { durable },
    );
    await opened.startJournal();
    expect(await Effect.runPromise(opened.journal.lastCursor())).toBe(0);
    await Effect.runPromise(
      opened.journal.append({
        kind: "user_message_accepted",
        startedAtMs: 10,
        model: null,
        userMessageId: "accepted",
        userMessageHash: "hash",
        titleText: "",
        submissionId: "submission",
        ref: {
          runnerId,
          workspaceId: "ws",
          workingDirectory: "/repo",
          runtimeKind: "codex",
          externalSessionId: "s",
        },
      }),
    );
    await opened.requester.request({ method: "invoke", command: "ready", args: {} });
    expect(seen.map((row) => row.cursor)).toEqual([1]);
    expect(JSON.parse(seen[0]!.body)).not.toHaveProperty("submissionId");
    expect(await Effect.runPromise(durable.journal.lastCursor())).toBe(24);
    accepted.end.close(new Error("Test complete"));
  });

  test("an older server can read but cannot start replay-dependent work", async () => {
    const [server, runner] = createInMemoryLinkTransport();
    const responder = responderOf(async () => ({ result: "read" }));
    const accepted = acceptRunnerLink({
      transport: server,
      responder,
      reportFailure: () => {},
      onHostEvent: () => {},
      onHostEventBatch: () => {},
      onJournalFrame: () => {},
    });
    const opened = await openRunnerLinkEnd(
      runner,
      { runnerId: crypto.randomUUID(), appVersion: "test" },
      () => responder,
      () => {},
    );
    const invoke = (command: string) =>
      accepted.end.request({ method: "invoke", command, args: {} });
    try {
      for (const command of [
        "live.startSession",
        "live.forkSession",
        "live.resumeSession",
        "live.continueInterruptedTurn",
        "live.sendUserMessage",
        "live.controlGoal",
        "queueAttachments.list",
      ]) {
        await expect(invoke(command)).rejects.toThrow("Update the server");
      }
      expect(await invoke("live.read")).toBe("read");
    } finally {
      opened.close();
    }
  });

  test("an older runner receives ordinary forks and file reads without new options", async () => {
    const [server, runner] = createInMemoryLinkTransport();
    const accepted = acceptRunnerLink({
      transport: server,
      responder: responderOf(async () => ({ result: null })),
      reportFailure: () => {},
      onHostEvent: () => {},
      onHostEventBatch: () => {},
      onJournalFrame: () => {},
    });
    const peer = createRunnerLinkEnd({
      transport: runner,
      responder: responderOf(async () => ({ result: "ran" })),
      refusal: () => null,
      control: () => ({ result: null }),
      reportFailure: () => {},
    });
    await peer.request({
      method: "runner.hello",
      runnerId: "5a6eb31f-021b-4c0c-8550-b3fa90f06aa0",
      appVersion: "test",
      supportedProtocolVersions: { min: 1, max: 1 },
      optionalCapabilities: [],
    });
    const invoke = (command: string, input: HostCommandInputRecord) =>
      accepted.end.request({ method: "invoke", command, args: { input } });
    const read = (args: HostCommandInputRecord) =>
      accepted.end.request({ method: "invoke", command: "filesystem_read_text_file", args });
    expect(await read({})).toBe("ran");
    await expect(read({ mediaPreview: true })).rejects.toThrow("does not support media previews");
    expect(await invoke("live.forkSession", {})).toBe("ran");
    await expect(invoke("live.sideChatFork", {})).rejects.toThrow("does not support side chats");
    await expect(invoke("live.forkSession", { activeForkMessageId: "reply" })).rejects.toThrow(
      "does not support side chats",
    );
    await expect(invoke("live.startSession", { delegation: {} })).rejects.toThrow(
      "does not support OpenDucktor subagents",
    );
    await expect(invoke("live.resumeSession", { delegation: {} })).rejects.toThrow(
      "does not support OpenDucktor subagents",
    );
    await expect(invoke("live.sendUserMessage", { notice: {} })).rejects.toThrow(
      "does not support OpenDucktor subagents",
    );
    await expect(
      accepted.end.request({
        method: "invoke",
        command: "runtimeProfiles.planPatch",
        args: { patch: { update: [{ disabledModels: [] }] } },
      }),
    ).rejects.toThrow("does not support runtime model preferences");
    accepted.end.close(new Error("Test complete"));
  });

  test("host events, their batches, and journal frames reach the server", async () => {
    const link = await openLink();
    const runnerEnd = link.runner;
    runnerEnd.sendFrame(encodeHostChannelFrame({ type: "host_event_batch", boundary: "start" }));
    runnerEnd.sendFrame(encodeHostChannelFrame({ type: "host_event" }, '{"event":1}'));
    runnerEnd.sendFrame(encodeHostChannelFrame({ type: "host_event_batch", boundary: "end" }));
    runnerEnd.sendFrame(
      encodeHostChannelFrame({ type: "journal_frame", cursor: 1 }, '{"kind":"turn_ended"}'),
    );
    // A frame of a newer runner is skipped.
    runnerEnd.sendFrame(new TextEncoder().encode('{"type":"newer_frame"}'));
    // The answer of a later request comes after the server read the frames.
    await runnerEnd.request({ method: "invoke", command: "owner_read", args: {} });
    expect(link.hostEvents).toEqual(["batch start", '{"event":1}', "batch end"]);
    expect(link.journal).toEqual([{ cursor: 1, body: '{"kind":"turn_ended"}' }]);
  });

  test("an end reads a request frame with a field of a newer end", async () => {
    const commands: string[] = [];
    const link = await openLink({
      serverInvoke: async (command) => {
        commands.push(`server:${command}`);
        return { result: null };
      },
      runnerInvoke: async (command) => {
        commands.push(`runner:${command}`);
        return { result: null };
      },
    });
    const runner = link.runner;
    const frame = (command: string) =>
      new TextEncoder().encode(
        JSON.stringify({
          type: "request",
          id: 90,
          method: "invoke",
          command,
          args: {},
          addedLater: true,
        }),
      );

    runner.sendFrame(frame("to-server"));
    link.server.sendFrame(frame("to-runner"));
    // Each end answers its requests in order, so these requests finish after the frames above.
    await link.server.request({ method: "invoke", command: "after", args: {} });
    await runner.request({ method: "invoke", command: "after", args: {} });

    expect(commands).toEqual([
      "server:to-server",
      "runner:to-runner",
      "runner:after",
      "server:after",
    ]);
  });

  test("a request frame with a wrong known field gets a refusal that names the error", async () => {
    const link = await openLink();
    const refusal = await link.runner
      .request({ method: "invoke", command: "", args: {} })
      .catch((cause: unknown) => cause);

    expect(refusal).toBeInstanceOf(HostChannelRequestError);
    expect(refusal).toMatchObject({
      message: expect.stringContaining("The runner link sent an invalid request:"),
    });
  });

  test("a reply of a newer end that this end cannot read fails its request", async () => {
    // The runner never answers the request itself, so only the newer reply can end it.
    const link = await openLink({ runnerInvoke: () => new Promise<HostChannelReply>(() => {}) });
    const failure = link.server
      .request({ method: "invoke", command: "git_get_branches", args: {} })
      .catch((cause: unknown) => cause);
    // The first request of the server has the ID 0.
    link.runner.sendFrame(
      new TextEncoder().encode('{"type":"error","id":0,"error":{"kind":"future_kind"}}'),
    );

    const read = await failure;
    expect(read).toMatchObject({
      message:
        "The runner link sent a reply that this OpenDucktor version cannot read. Update the server and the runner to the same OpenDucktor version.",
    });
  });

  test("an unknown request kind gets a refusal and the link stays open", async () => {
    const link = await openLink({ runnerInvoke: async () => ({ result: "ok" }) });
    link.runner.sendFrame(
      new TextEncoder().encode('{"type":"request","id":99,"method":"runner.future"}'),
    );
    expect(await link.server.request({ method: "invoke", command: "x", args: {} })).toBe("ok");
  });
});
