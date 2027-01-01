import { expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { createInMemoryLinkTransport } from "../../../infrastructure/runner-link/in-memory-link-transport";
import { createRunnerSessionJournal } from "../../../infrastructure/runner-link/runner-session-journal";
import { openServerLinkEnd } from "../../../infrastructure/runner-link/server-end";
import { refuseUnknownCommand } from "../../../interface/runner-link/runner-link-operations";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { unexpectedEffectCall } from "../../../test-support/service-test-doubles";
import { createStandaloneLink } from "./standalone-link";

const serverId = crypto.randomUUID();
const responder = { invoke: refuseUnknownCommand, isCancellable: () => false };
const fact = (atMs: number) =>
  JSON.stringify({
    kind: "session_activity",
    rootRef: {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: "native",
    },
    atMs,
  });

test("a runner that cannot replay waits longer each time, and starts again at the first pause after a replay", async () => {
  let rows = [{ cursor: 2, factJson: fact(2) }];
  const applied: number[] = [];
  const faults: string[] = [];
  const pauses: string[] = [];
  const paused = Promise.withResolvers<void>();
  const network = createStandaloneLink({
    browserVideo: false,
    connector: {
      endpoint: unexpectedEffectCall("connector", "endpoint"),
      discover: unexpectedEffectCall("connector", "discover"),
      redeem: unexpectedEffectCall("connector", "redeem"),
      connect: () =>
        Effect.sync(() => {
          const [server, runner] = createInMemoryLinkTransport();
          void openServerLinkEnd(
            server,
            () => ({
              responder,
              onHostEvent: () => {},
              onHostEventBatch: () => {},
              applySessionFact: (_fact, cursor) =>
                Effect.sync(() => {
                  applied.push(cursor);
                  // The network drops this link after its last acknowledgement.
                  if (cursor === 2) setTimeout(() => server.close(new Error("Lost.")), 5);
                }),
            }),
            (cause) => faults.push(String(cause)),
            {
              admission: { serverId, runnerId: TEST_RUNNER_ID, appliedCursor: 0 },
              readCommitted: () => Effect.succeed(0),
            },
          );
          return runner;
        }),
    },
    registration: {
      runnerId: TEST_RUNNER_ID,
      credential: "proof",
      binding: { serverId, serverUrl: "http://127.0.0.1:1", allowHttp: false },
    },
    instanceId: "instance",
    appVersion: "1.0.0",
    durable: createRunnerSessionJournal({
      append: unexpectedEffectCall("journal", "append"),
      lastCursor: () => Effect.succeed(2),
      readAfter: (cursor) =>
        Effect.sync(() => ({ lastCursor: 2, rows: rows.filter((row) => row.cursor > cursor) })),
      prune: () => Effect.void,
    }),
    status: (message) => {
      const pause = /in ([\d.]+) seconds/.exec(message)?.[1];
      if (!pause) return;
      pauses.push(pause);
      if (pauses.length === 2) rows = [{ cursor: 1, factJson: fact(1) }, ...rows];
      if (pauses.length === 3) paused.resolve();
    },
    report: (error) => Effect.sync(() => faults.push(error.message)),
  });
  const running = Effect.runFork(
    network.run({
      responder,
      disconnect: () => Effect.void,
    }),
  );
  await paused.promise;
  await Effect.runPromise(Fiber.interrupt(running));

  expect(pauses).toEqual(["0.5", "1", "0.5"]);
  expect(applied).toEqual([1, 2]);
  expect(faults.join(" ")).toContain("Cannot replay missing session fact 1");
});
