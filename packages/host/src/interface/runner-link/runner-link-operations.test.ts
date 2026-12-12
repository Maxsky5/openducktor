import { describe, expect, test } from "bun:test";
import { Deferred, Effect } from "effect";
import { z } from "zod";
import { RunnerOperationError } from "../../effect/host-errors";
import { openTestLinkEnds } from "../../test-support/test-runner-link";
import type { HostChannelReply } from "../../ports/runner-link-channel-port";
import {
  callOperation,
  operationResponder,
  requestOverLink,
  type OperationHandlers,
} from "./runner-link-operations";

const REGISTRY = {
  "test.add": {
    input: z.strictObject({ a: z.number(), b: z.number() }),
    result: z.object({ sum: z.number() }),
  },
  "test.steps": {
    input: z.strictObject({ count: z.number() }),
    result: z.null(),
    event: z.strictObject({ step: z.number() }),
  },
  "test.wait": {
    input: z.strictObject({}),
    result: z.null(),
    cancellable: true,
  },
} as const;

const refuseCommand = (command: string): Promise<HostChannelReply> =>
  Promise.resolve({
    error: {
      kind: "refused",
      failure: { code: "function_unavailable", message: `No ${command}.`, nextAction: "Update." },
    },
  });

/** Opens a link whose runner answers the operations of `REGISTRY` with `handlers`. */
const openLink = async (handlers: OperationHandlers<typeof REGISTRY>) =>
  (
    await openTestLinkEnds({
      serverResponder: operationResponder({}, {}, refuseCommand),
      runnerResponder: operationResponder(REGISTRY, handlers, refuseCommand),
    })
  ).server;

const handlers: OperationHandlers<typeof REGISTRY> = {
  "test.add": ({ a, b }) => Effect.succeed({ sum: a + b }),
  "test.steps": ({ count }, _signal, emit) =>
    Effect.sync(() => {
      for (let step = 1; step <= count; step += 1) emit?.({ step });
      return null;
    }),
  "test.wait": () => Effect.never,
};

describe("runner link operations", () => {
  test("the server reads the result of a runner operation", async () => {
    const end = await openLink(handlers);
    const result = await Effect.runPromise(
      callOperation(REGISTRY, end, "test.add", { a: 2, b: 3 }),
    );
    expect(result).toEqual({ sum: 5 });
  });

  test("invalid input fails on the runner with a validation error", async () => {
    const end = await openLink(handlers);
    const error = await Effect.runPromise(
      Effect.flip(callOperation(REGISTRY, end, "test.add", { a: "2" })),
    );
    expect(error).toMatchObject({ _tag: "HostValidationError", field: "input" });
  });

  test("the events of an operation reach the caller before its result", async () => {
    const end = await openLink(handlers);
    const seen: string[] = [];
    await Effect.runPromise(
      callOperation(REGISTRY, end, "test.steps", { count: 2 }, ({ step }) =>
        seen.push(`step ${step}`),
      ).pipe(Effect.tap(() => Effect.sync(() => seen.push("result")))),
    );
    expect(seen).toEqual(["step 1", "step 2", "result"]);
  });

  test("an operation runs without events when the caller reads none", async () => {
    const gotEmit: boolean[] = [];
    const end = await openLink({
      ...handlers,
      "test.steps": (_input, _signal, emit) =>
        Effect.sync(() => {
          gotEmit.push(emit !== undefined);
          return null;
        }),
    });
    await Effect.runPromise(callOperation(REGISTRY, end, "test.steps", { count: 1 }));
    expect(gotEmit).toEqual([false]);
  });

  test("an event that this build cannot read fails the call", async () => {
    const end = await openLink({
      ...handlers,
      "test.steps": (_input, _signal, emit) =>
        Effect.sync(() => {
          // SAFETY: the test sends an event that does not match the event schema.
          emit?.({ step: "one" } as never);
          return null;
        }),
    });
    const failure = await Effect.runPromise(
      Effect.flip(callOperation(REGISTRY, end, "test.steps", { count: 1 }, () => {})),
    );
    expect(failure).toBeInstanceOf(RunnerOperationError);
    expect(failure.message).toBe(
      "The runner link sent an event of test.steps that this build cannot read.",
    );
  });

  test("an interrupted call cancels an operation that its schema marks cancellable", async () => {
    const aborted = Deferred.makeUnsafe<void>();
    const end = await openLink({
      ...handlers,
      "test.wait": (_input, signal) =>
        Effect.callback<null>(() => {
          signal.addEventListener("abort", () => Deferred.doneUnsafe(aborted, Effect.void));
        }),
    });
    await Effect.runPromise(
      callOperation(REGISTRY, end, "test.wait", {}).pipe(
        Effect.timeout("10 millis"),
        Effect.ignore,
      ),
    );
    await Effect.runPromise(Deferred.await(aborted));
  });

  test("a command that the registry does not have goes to the fallback", async () => {
    const end = await openLink(handlers);
    const failure = await Effect.runPromise(
      Effect.flip(requestOverLink(end, { method: "invoke", command: "test.unknown", args: {} })),
    );
    expect(failure).toBeInstanceOf(RunnerOperationError);
    expect(failure).toMatchObject({
      operation: "test.unknown",
      response: { message: "No test.unknown. Update." },
    });
  });
});
