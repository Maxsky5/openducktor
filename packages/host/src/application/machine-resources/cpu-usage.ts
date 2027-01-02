import type { MachineResources } from "@openducktor/contracts";
import { Clock, Effect } from "effect";
import type { MachineCpuTicks, MachineLoad } from "../../domain/machine-resources/machine-facts";
import type {
  MachineResourcesError,
  MachineResourcesPort,
} from "../../ports/machine-resources-port";

/** Two samples closer than this give a value that jumps. */
const SAMPLE_GAP_MS = 500;
/** An older sample gives the use of a time that the user no longer sees. */
const SAMPLE_LIFETIME_MS = 5_000;

type Sample = { atMs: number; ticks: MachineCpuTicks };
type CpuReading = MachineResources["cpu"];

/** The use between two samples, or null when the counters did not advance, as after a wrap. */
const usedPercent = (from: MachineCpuTicks, to: MachineCpuTicks): number | null => {
  const total = to.total - from.total;
  if (total <= 0) return null;
  return Math.min(100, Math.max(0, ((to.busy - from.busy) / total) * 100));
};

/** Gives the CPU use of the machine from the counters of two load reads. */
export const createCpuUsage = (port: Pick<MachineResourcesPort, "readLoad">) => {
  let previous: Sample | null = null;

  const recentUse = (ticks: MachineCpuTicks, nowMs: number): number | null => {
    if (!previous) return null;
    const age = nowMs - previous.atMs;
    return age >= SAMPLE_GAP_MS && age <= SAMPLE_LIFETIME_MS
      ? usedPercent(previous.ticks, ticks)
      : null;
  };

  return {
    /** Reads the use up to `load`. Without a recent sample, it takes a second one. */
    read: ({ cpuTicks }: MachineLoad): Effect.Effect<CpuReading, MachineResourcesError> =>
      Effect.gen(function* () {
        if (!cpuTicks.value) return { status: "unavailable", reason: cpuTicks.error };
        const first = cpuTicks.value;
        const nowMs = yield* Clock.currentTimeMillis;
        const recent = recentUse(first, nowMs);
        previous = { atMs: nowMs, ticks: first };
        if (recent !== null) return { status: "ok", value: { usedPercent: recent } };

        yield* Effect.sleep(SAMPLE_GAP_MS);
        const { cpuTicks: next } = yield* port.readLoad();
        if (!next.value) return { status: "unavailable", reason: next.error };
        previous = { atMs: yield* Clock.currentTimeMillis, ticks: next.value };
        const used = usedPercent(first, next.value);
        return used === null
          ? { status: "unavailable", reason: "The CPU time of the system did not advance." }
          : { status: "ok", value: { usedPercent: used } };
      }),
  };
};
