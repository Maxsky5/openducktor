import type { MachineAlert, MachineDisk } from "@openducktor/contracts";
import {
  type AlertSignal,
  diskSignal,
  type MemoryCheck,
} from "../../domain/machine-resources/machine-alert-rules";

/** What the good reads of one source say. Undefined before its first good read. */
type SourceState = { problem: { startedAtMs: number | null } | null } | undefined;

const nextState = (state: SourceState, signal: AlertSignal, nowMs: number): SourceState => {
  const problem = state?.problem ?? null;
  if (signal === "end") return { problem: null };
  if (signal === "keep" || problem) return { problem };
  return { problem: { startedAtMs: state ? nowMs : null } };
};

/**
 * Keeps which problems of the machine run now. A failed read never starts or ends one. A problem of
 * the first good read of the memory or of a disk has no start time, because it was already there.
 */
export const createMachineAlerts = () => {
  let memoryState: SourceState;
  let diskStates = new Map<string, SourceState>();

  return {
    /** Applies one measure and gives the problems that run after it. */
    update(memory: MemoryCheck, disks: readonly MachineDisk[], nowMs: number): MachineAlert[] {
      const alerts: MachineAlert[] = [];
      if (memory.signal !== null) memoryState = nextState(memoryState, memory.signal, nowMs);
      if (memoryState?.problem)
        alerts.push({ kind: "memory", ...memoryState.problem, freeBytes: memory.freeBytes });

      // A disk that the runner no longer watches leaves the map, and its problem ends.
      const watched = new Map<string, SourceState>();
      for (const { id, name, space } of disks) {
        const readable = space.status === "ok";
        const before = diskStates.get(id);
        const state = readable ? nextState(before, diskSignal(space.value), nowMs) : before;
        watched.set(id, state);
        if (state?.problem)
          alerts.push({
            kind: "disk",
            disk: { id, name },
            ...state.problem,
            freeBytes: readable ? space.value.freeBytes : null,
          });
      }
      diskStates = watched;
      return alerts;
    },
  };
};
