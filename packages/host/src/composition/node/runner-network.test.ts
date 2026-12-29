import { expect, test } from "bun:test";
import { Effect, Redacted } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { createInMemoryLinkTransport } from "../../infrastructure/runner-link/in-memory-link-transport";
import { openRunnerLinkEnd } from "../../infrastructure/runner-link/runner-end";
import { createRunnerSessionJournal } from "../../infrastructure/runner-link/runner-session-journal";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import { unexpectedEffectCall } from "../../test-support/service-test-doubles";
import { createRunnerNetwork } from "./runner-network";

const run = Effect.runPromise;
const runnerId = crypto.randomUUID();
const serverId = crypto.randomUUID();

test("a stalled remote link shows its cause, then fails its heartbeat check so that the runner reconnects", async () => {
  const runners = createTestRunnerRegistry([{ runnerId, workspaceId: "repo" }]);
  const responder = { invoke: async () => ({ result: null }), isCancellable: () => false };
  const faulted = Promise.withResolvers<string>();
  runners.subscribe(({ runners: [row] }) => {
    if (row?.status === "recovering" && row.reason) faulted.resolve(row.reason);
  });
  let fail = true;
  const network = createRunnerNetwork({
    serverId,
    runners,
    store: {
      authenticate: () =>
        Effect.succeed({ runnerId, kind: "remote", proof: Redacted.make("proof") }),
      authorize: () => Effect.void,
    },
    journal: { applied: () => Effect.succeed(0) },
    pairing: () => {},
    createSide: () => ({
      side: {
        responder,
        onHostEvent: () => {},
        onHostEventBatch: () => {},
        applySessionFact: () => Effect.void,
      },
      closeHostEvents: () => {},
      flushEvents: () => Effect.void,
    }),
    recover: (connection) =>
      fail
        ? Effect.fail(
            new HostOperationError({ operation: "recovery", message: "Codex did not answer." }),
          )
        : runners.setStatus(connection, "online"),
  });
  const listener = network.listen("https://server.example", () => {});
  const connect = async () => {
    const [server, runner] = createInMemoryLinkTransport();
    const admission = await run(listener.admit("credential"));
    admission.open(server);
    const closed = Promise.withResolvers<void>();
    const end = await openRunnerLinkEnd(
      runner,
      { runnerId, serverId, appVersion: "1.0.0" },
      () => responder,
      () => {},
      {
        durable: createRunnerSessionJournal({
          append: unexpectedEffectCall("runner network", "append"),
          lastCursor: () => Effect.succeed(0),
          readAfter: () => Effect.succeed({ lastCursor: 0, rows: [] }),
          prune: () => Effect.void,
        }),
        onClose: () => closed.resolve(),
      },
    );
    // The socket handler runs this check at each heartbeat and closes the link on a failure.
    const heartbeat = async () => {
      const checked = await run(Effect.result(admission.check()));
      if (checked._tag === "Failure") server.close(checked.failure);
    };
    return { end, heartbeat, closed: closed.promise, isClosed: runner.isClosed };
  };

  const first = await connect();
  expect(await faulted.promise).toBe("Codex did not answer.");
  expect(first.isClosed()).toBe(false);
  expect((await run(Effect.flip(runners.registry.resolve({ runnerId })))).message).toContain(
    "Codex did not answer. Correct the cause. The runner reconnects",
  );
  await first.heartbeat();
  await first.closed;

  fail = false;
  const online = Promise.withResolvers<void>();
  runners.subscribe(({ runners: [row] }) => {
    if (row?.status === "online") online.resolve();
  });
  const second = await connect();
  await online.promise;
  await second.heartbeat();
  expect(second.isClosed()).toBe(false);
  second.end.close();
  listener.close();
});
