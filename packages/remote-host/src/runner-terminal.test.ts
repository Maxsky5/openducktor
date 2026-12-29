import { expect, test } from "bun:test";
import { Effect } from "effect";
import {
  type TerminalProtocolFrame,
  type TerminalClientMessage,
  TERMINAL_PROTOCOL_VERSION as version,
  decodeTerminalListSummary,
} from "@openducktor/contracts";
import type { TerminalPtyHandlers, TerminalPtyPort } from "@openducktor/host";
import { createRunnerFixture } from "./runner-network.test-support";

const run = Effect.runPromise;

const createPty = () => {
  const started = Promise.withResolvers<TerminalPtyHandlers>();
  const writes: string[] = [];
  let resized = Promise.withResolvers<number>();
  const port: TerminalPtyPort = {
    start: (_, handlers) =>
      Effect.sync(() => {
        started.resolve(handlers);
        return {
          supportsOutputPause: true,
          pauseOutput: () => Effect.void,
          resumeOutput: () => Effect.void,
          hasChildProcesses: () => Effect.succeed(false),
          terminate: () => Effect.sync(() => handlers.onExit({ exitCode: 0, signal: null })),
          write: (data) =>
            Effect.sync(() => {
              writes.push(new TextDecoder().decode(data));
              handlers.onOutput(data);
            }),
          resize: (grid) =>
            Effect.sync(() => {
              resized.resolve(grid.columns);
              resized = Promise.withResolvers<number>();
            }),
        };
      }),
  };
  return { port, writes, nextResize: () => resized.promise, started: started.promise };
};

// The test migrates the stores of a server and two runners, and waits for a real reconnect.
test("a terminal stays on its runner and resumes only unacknowledged output after a link loss", async () => {
  const { root, server, wait, controller, enable, configuration, connect } =
    await createRunnerFixture();
  const frames: TerminalProtocolFrame[] = [];
  let changed = Promise.withResolvers<void>();
  const client = server.openTerminalSession((message, payload) => {
    frames.push({ message, payload });
    changed.resolve();
    changed = Promise.withResolvers<void>();
  });
  const next = async (type: TerminalProtocolFrame["message"]["type"]) => {
    while (true) {
      const index = frames.findIndex(
        (frame) => frame.message.type === type || frame.message.type === "protocol_error",
      );
      if (index < 0) {
        await changed.promise;
        continue;
      }
      const frame = frames.splice(index, 1)[0]!;
      if (frame.message.type === "protocol_error") throw new Error(frame.message.failure.message);
      return frame;
    }
  };
  const send = (message: TerminalClientMessage, payload = new Uint8Array()) =>
    run(client.handle(message, payload));
  try {
    const pty = createPty();
    const { runnerId } = await connect("alpha", pty.port);
    await connect("beta");
    const { ref, list } = await run(
      server.dispatch("terminal_create", { runnerId, context: {}, workingDir: root }),
    );
    await send({ type: "observe_activity", version });
    await next("activity_snapshot_start");
    await next("activity_snapshot_end");
    await send({
      type: "observe_list",
      version,
      runnerId,
      subscriptionId: "list",
      filter: { kind: "all" },
    });
    expect((await next("list_snapshot_start")).message).toMatchObject({
      hostInstanceId: list.hostInstanceId,
      revision: list.revision,
    });
    expect(decodeTerminalListSummary((await next("list_updated")).payload).terminalId).toBe(
      ref.terminalId,
    );
    await next("list_snapshot_end");
    await send({ version, type: "attach", ...ref, lastConsumedSequence: null });
    expect((await next("snapshot")).message).toMatchObject(ref);
    const firstSize = pty.nextResize();
    await send({ version, type: "resize", ...ref, columns: 91, rows: 30 });
    expect(await firstSize).toBe(91);
    const restoredSize = pty.nextResize();
    await send({ version, type: "input", ...ref }, new TextEncoder().encode("before"));
    const before = await next("output");
    if (before.message.type !== "output") throw new Error("Missing output");
    expect(new TextDecoder().decode(before.payload)).toBe("before");
    await run(controller.disable());
    await wait(runnerId, "offline");
    (await pty.started).onOutput(new TextEncoder().encode("offline"));
    // Keep the last acknowledgement in flight until the replacement publishes its only online event.
    const { registry } = server.runners;
    const resolve = registry.resolve;
    const offline = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    registry.resolve = (target, capability) => {
      registry.resolve = resolve;
      return resolve(target, capability).pipe(
        Effect.tapError(() =>
          Effect.promise(() => {
            offline.resolve();
            return finish.promise;
          }),
        ),
      );
    };
    const pending = send({ version, type: "ack", ...ref, sequenceEnd: before.message.sequenceEnd });
    try {
      await offline.promise;
      // WebSocket messages can arrive concurrently. A resize waits behind the acknowledgement.
      const resize = send({ version, type: "resize", ...ref, columns: 83, rows: 26 });
      const reconnected = Promise.withResolvers<void>();
      const unsubscribe = server.runners.subscribe(({ runners }) => {
        if (runners.every((row) => row.status === "online")) reconnected.resolve();
      });
      try {
        await enable(configuration.listenPort);
        await reconnected.promise;
        finish.resolve();
        await resize;
      } finally {
        unsubscribe();
      }
    } finally {
      finish.resolve();
      await pending;
    }
    expect((await next("list_snapshot_start")).message).toMatchObject({
      hostInstanceId: list.hostInstanceId,
    });
    expect((await next("snapshot")).message).toMatchObject(ref);
    const replay = await next("output");
    expect(replay.message).toMatchObject({
      ...ref,
      sequenceStart: before.message.sequenceEnd,
      replay: true,
    });
    expect(new TextDecoder().decode(replay.payload)).toBe("offline");
    expect(await restoredSize).toBe(83);
    expect(pty.writes).toEqual(["before"]);
  } finally {
    await run(client.close());
  }
}, 10000);

// The snapshots travel through a real runner connection and a multiplexed terminal stream.
test("two subscriptions that open the same terminal channel each receive one snapshot", async () => {
  const { server, connect } = await createRunnerFixture();
  const snapshots: Record<string, string[]> = {};
  const done = Promise.withResolvers<void>();
  const client = server.openTerminalSession((message) => {
    if (message.type === "list_snapshot_start" || message.type === "list_snapshot_end") {
      (snapshots[message.subscriptionId] ??= []).push(message.type);
    }
    if (message.type === "activity_snapshot_end") done.resolve();
    if (message.type === "protocol_error") done.reject(new Error(message.failure.message));
  });
  try {
    const { runnerId } = await connect("alpha");
    await Promise.all(
      ["first", "second"].map((subscriptionId) =>
        run(
          client.handle(
            {
              type: "observe_list",
              version,
              runnerId,
              subscriptionId,
              filter: { kind: "all" },
            },
            new Uint8Array(),
          ),
        ),
      ),
    );
    await run(client.handle({ type: "observe_activity", version }, new Uint8Array()));
    await done.promise;
    expect(snapshots).toEqual({
      first: ["list_snapshot_start", "list_snapshot_end"],
      second: ["list_snapshot_start", "list_snapshot_end"],
    });
  } finally {
    await run(client.close());
  }
}, 5000);
