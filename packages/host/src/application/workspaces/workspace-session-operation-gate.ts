import { backgroundGate } from "../operation-progress/background-operation-progress";
import type { WorkspaceSessionRefInput } from "@openducktor/contracts";
import { Effect } from "effect";
import { createSerialGate } from "../../effect/serial-gate";
import { CurrentStartupProgress } from "../agent-sessions/session-startup-progress";

export const workspaceSessionKey = (ref: WorkspaceSessionRefInput): string =>
  JSON.stringify([ref.workspaceId, ref.sessionId]);

/** Runs the operations of one session one at a time, in arrival order. */
export const createWorkspaceSessionOperationGate = () => {
  const gate = createSerialGate();

  return {
    run: <A, E, R>(ref: WorkspaceSessionRefInput, operation: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const key = workspaceSessionKey(ref);
        const progress = yield* CurrentStartupProgress;
        const waiting = gate.isActive(key);
        if (waiting && progress) {
          progress.phase("waiting");
          progress.step({
            id: "waiting",
            label: "Wait for earlier session action",
            state: "waiting",
          });
        }
        if (!progress)
          return yield* backgroundGate(gate, key, operation, "Wait for another session action");
        return yield* gate.run(
          key,
          Effect.sync(() => {
            if (waiting && progress) {
              progress.step({
                id: "waiting",
                label: "Wait for earlier session action",
                state: "completed",
              });
              progress.phase("running");
            }
          }).pipe(Effect.andThen(operation)),
        );
      }),
    /** Reports whether an operation holds or waits for the gate. Never waits. */
    isActive: (ref: WorkspaceSessionRefInput): boolean => gate.isActive(workspaceSessionKey(ref)),
  };
};
