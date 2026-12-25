import type { HostRuntimeStatus, RuntimeKind } from "@openducktor/contracts";
import { Effect } from "effect";
import { createHostEventBus } from "../events/host-event-bus";
import { createTestSignal } from "./test-signal";

/** An event bus for a test host, and a wait for the runtime states that the host publishes on it. */
export const createRuntimeStatusWatch = () => {
  const statuses = new Map<RuntimeKind, HostRuntimeStatus>();
  const signal = createTestSignal();
  const eventBus = createHostEventBus({
    report: ({ cause }) => {
      throw new Error("Host event delivery failed.", { cause });
    },
  });
  eventBus.subscribe("openducktor://runtime-changed", ({ channel, payload }) => {
    if (channel !== "openducktor://runtime-changed" || payload.type !== "runtime_changed") return;
    statuses.set(payload.status.kind, payload.status);
    signal.notify();
  });
  /** Waits until each runtime has the state. */
  const untilState = (
    kinds: readonly RuntimeKind[],
    state: HostRuntimeStatus["state"],
  ): Effect.Effect<void, Error> => {
    const others = () => kinds.filter((kind) => statuses.get(kind)?.state !== state);
    return signal.until(() => others().length === 0, {
      limitMs: 3_000,
      failure: () => `These runtimes did not reach '${state}': ${others().join(", ")}.`,
    });
  };
  return { eventBus, statuses, untilState };
};
