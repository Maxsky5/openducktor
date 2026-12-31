import { expect, test } from "bun:test";
import { Effect } from "effect";
import type { TransferMove } from "@openducktor/contracts";
import { createHostEventBus } from "../../events/host-event-bus";
import { HostValidationError } from "../../effect/host-errors";
import { completeTransfer } from "./transfer-completion";
import { createTransferProgress } from "./transfer-progress";

function move(decision: TransferMove["decision"]): TransferMove {
  return {
    kind: "task",
    taskId: "a",
    workspaceId: "workspace",
    moveId: crypto.randomUUID(),
    sourceRunnerId: crypto.randomUUID(),
    targetRunnerId: crypto.randomUUID(),
    decision,
    phase: "moving",
    active: [],
    held: [],
    problem: null,
    cleanup: [],
  };
}

test.each(["publishProgress", "cleanup"] as const)(
  "a %s failure cannot strand held work after rollback",
  async (step) => {
    const held = ["message"];
    const delivered: string[] = [];
    const result = completeTransfer(move("failed"), {
      publishOwner: Effect.die("Cannot change owner"),
      activate: Effect.die("Cannot activate the target"),
      publishProgress: Effect.void,
      cleanup: Effect.void,
      [step]: Effect.fail(new HostValidationError({ message: "Operation failed" })),
      release: Effect.sync(() => {
        delivered.push(...held.splice(0));
      }),
    });
    await expect(Effect.runPromise(result)).rejects.toThrow("Operation failed");
    expect(delivered).toEqual(["message"]);
  },
);

test.each(["publishOwner", "activate"] as const)(
  "a failed %s stays visible after successful cleanup until the next move",
  async (step) => {
    const committed = move("committed");
    const next = move(null);
    let rows: TransferMove[] = [{ ...committed }];
    const progress = createTransferProgress(
      {
        store: { list: () => Effect.succeed(rows.slice()) },
        eventBus: createHostEventBus({
          report: ({ cause }) => {
            throw cause;
          },
        }),
      },
      new Map(),
    );
    const error = new HostValidationError({ message: "Target offline" });
    await Effect.runPromise(
      completeTransfer(committed, {
        publishOwner: Effect.void,
        activate: Effect.void,
        [step]: Effect.fail(error),
        publishProgress: progress.publishDecision(committed),
        cleanup: Effect.sync(() => {
          rows = [];
        }),
        release: Effect.void,
      }),
    );
    const read = () => Effect.runPromise(progress.read(committed));
    expect((await read()).moves).toMatchObject([
      {
        decision: "committed",
        targetRunnerId: committed.targetRunnerId,
        problem: { cause: expect.stringContaining("Target offline") },
        cleanup: [],
      },
    ]);
    rows = [next];
    expect((await read()).moves).toEqual([next]);
    rows = [];
    expect((await read()).moves).toEqual([]);
  },
);
