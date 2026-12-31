import { Effect } from "effect";
import {
  transferOwnerKey,
  type TransferOwner,
  type TransferMove,
  type TransferSnapshot,
} from "@openducktor/contracts";
import { toHostOperationError } from "../../effect/host-errors";
import type { Active } from "./transfer-admission";
import type { TransferDependencies } from "./transfer-dependencies";
import { createSerialGate } from "../../effect/serial-gate";

export function createTransferProgress(
  services: {
    store: Pick<TransferDependencies["store"], "list">;
    eventBus: TransferDependencies["eventBus"];
  },
  running: ReadonlyMap<string, Pick<Active, "move">>,
) {
  const { store: transfers, eventBus } = services;
  const revisions = new Map<string, number>();
  const gate = createSerialGate();
  // A command failure can contain terminal output. Keep it out of the server database.
  const failures = new Map<string, TransferMove>();
  const snapshot = (workspaceId: string) =>
    Effect.gen(function* () {
      const rows = yield* transfers.list(workspaceId);
      const moves = rows.map((m) => {
        const key = transferOwnerKey(m);
        const last = failures.get(key);
        if (last && last.moveId !== m.moveId) failures.delete(key);
        const current = running.get(m.moveId);
        if (current && !current.move.decision) return structuredClone(current.move);
        if (current)
          return {
            ...m,
            problem: current.move.problem,
            childSessionIds: current.move.childSessionIds,
          };

        if (last?.moveId === m.moveId) return { ...m, problem: last.problem };
        return m;
      });
      for (const last of failures.values()) {
        if (
          last.workspaceId === workspaceId &&
          last.decision === "committed" &&
          !moves.some((m) => m.moveId === last.moveId)
        )
          moves.push(last);
      }
      return {
        workspaceId,
        revision: revisions.get(workspaceId) ?? 0,
        moves,
      } satisfies TransferSnapshot;
    }).pipe(Effect.mapError((e) => toHostOperationError(e, "transfer.read")));
  const read = ({ workspaceId }: { workspaceId: string }) =>
    gate.run(workspaceId, snapshot(workspaceId));
  const publish = ({ workspaceId }: TransferOwner) =>
    gate.run(
      workspaceId,
      Effect.gen(function* () {
        const payload = yield* snapshot(workspaceId);
        payload.revision++;
        revisions.set(workspaceId, payload.revision);
        eventBus.publish({ channel: "openducktor://runner-transfers-updated", payload });
      }),
    );
  const publishDecision = (move: TransferMove) =>
    Effect.suspend(() => {
      if (move.problem)
        failures.set(transferOwnerKey(move), { ...move, cleanup: [], held: [], active: [] });
      return publish(move);
    });
  return { publish, read, publishDecision };
}
