import { Effect } from "effect";
import {
  transferOwnerKey,
  type TransferOwner,
  type TransferMove,
  type TransferSnapshot,
} from "@openducktor/contracts";
import { toHostOperationError } from "../../../effect/host-errors";
import type { Active } from "./transfer-admission";
import type { NodeServerServices } from "./node-server-handlers";
import { createSerialGate } from "../../../effect/serial-gate";

export function createTransferProgress(services: NodeServerServices, running: Map<string, Active>) {
  const {
    assets: { transfers },
    eventBus,
  } = services;
  const revisions = new Map<string, number>();
  const gate = createSerialGate();
  // A command failure can contain terminal output. Keep it out of the server database.
  const failures = new Map<string, Pick<TransferMove, "moveId" | "problem">>();
  const rememberFailure = (m: TransferMove) =>
    failures.set(transferOwnerKey(m), { moveId: m.moveId, problem: m.problem });
  const snapshot = (workspaceId: string) =>
    Effect.gen(function* () {
      const moves = yield* transfers.list(workspaceId);
      return {
        workspaceId,
        revision: revisions.get(workspaceId) ?? 0,
        moves: moves.map((m) => {
          const current = running.get(m.moveId);
          if (current && !current.move.decision) return structuredClone(current.move);
          if (current)
            return {
              ...m,
              problem: current.move.problem,
              childSessionIds: current.move.childSessionIds,
            };
          const last = failures.get(transferOwnerKey(m));
          if (last?.moveId === m.moveId) return { ...m, problem: last.problem };
          return m;
        }),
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
  return { publish, read, rememberFailure };
}
