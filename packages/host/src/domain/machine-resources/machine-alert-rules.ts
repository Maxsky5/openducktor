import { GIGABYTE, MEGABYTE } from "@openducktor/core";
import type { MachineFact, MachineMemory, MachineMemoryPressure } from "./machine-facts";

/** What one read says about a problem. Between the two limits, the problem keeps its state. */
export type AlertSignal = "start" | "end" | "keep";

const DISK_LIMIT_BYTES = 10 * GIGABYTE;
const DISK_LIMIT_SHARE = 0.05;
const DISK_END_FACTOR = 1.25;

export const diskSignal = (space: { freeBytes: number; totalBytes: number }): AlertSignal => {
  const limit = Math.min(DISK_LIMIT_BYTES, space.totalBytes * DISK_LIMIT_SHARE);
  if (space.freeBytes < limit) return "start";
  return space.freeBytes > limit * DISK_END_FACTOR ? "end" : "keep";
};

/** The `NOTE_MEMORYSTATUS_PRESSURE_*` values of XNU. */
const MACOS_CRITICAL = 4;
const MACOS_LEVELS: ReadonlySet<number> = new Set([1, 2, MACOS_CRITICAL]);

const LINUX_START_STALL_PERCENT = 10;
const LINUX_END_STALL_PERCENT = 4;
const LINUX_LOW_MEMORY_SHARE = 0.1;

const WINDOWS_START_BYTES = 400 * MEGABYTE;
const WINDOWS_END_BYTES = 1000 * MEGABYTE;

export type MemoryCheck = {
  /** Null when the system did not report what the check needs. */
  signal: AlertSignal | null;
  /**
   * The memory that is left, or null when a value that it needs is unknown. Without the pressure, a
   * Windows machine can have less left than its free physical memory.
   */
  freeBytes: number | null;
  /** Why the system cannot tell that it runs out of memory, or null when it can. */
  unavailable: string | null;
};

/** Windows can have free physical memory and no memory left to commit, so the smaller value counts. */
const windowsFreeBytes = (memory: MachineMemory, pressure: { availableCommitBytes: number }) =>
  Math.min(memory.availableBytes, pressure.availableCommitBytes);

const memorySignal = (
  pressure: MachineMemoryPressure,
  memory: MachineMemory | undefined,
): AlertSignal | null => {
  if (pressure.source === "macos_level") return pressure.level === MACOS_CRITICAL ? "start" : "end";
  if (!memory) return null;
  if (pressure.source === "linux_psi") {
    const low = memory.availableBytes < memory.totalBytes * LINUX_LOW_MEMORY_SHARE;
    if (!low || pressure.fullAvg10 < LINUX_END_STALL_PERCENT) return "end";
    return pressure.fullAvg10 >= LINUX_START_STALL_PERCENT ? "start" : "keep";
  }
  const free = windowsFreeBytes(memory, pressure);
  if (free < WINDOWS_START_BYTES) return "start";
  return free > WINDOWS_END_BYTES ? "end" : "keep";
};

const pressureProblem = ({ value, error }: MachineFact<MachineMemoryPressure>): string | null => {
  if (!value) return error ?? null;
  return value.source === "macos_level" && !MACOS_LEVELS.has(value.level)
    ? `macOS reported an unknown memory pressure level: ${value.level}.`
    : null;
};

export const checkMemory = (
  { value: memory }: MachineFact<MachineMemory>,
  pressure: MachineFact<MachineMemoryPressure>,
): MemoryCheck => {
  const available = memory?.availableBytes ?? null;
  const unavailable = pressureProblem(pressure);
  if (!pressure.value || unavailable !== null)
    return { signal: null, freeBytes: null, unavailable };
  return {
    signal: memorySignal(pressure.value, memory),
    freeBytes:
      memory && pressure.value.source === "windows_commit"
        ? windowsFreeBytes(memory, pressure.value)
        : available,
    unavailable: null,
  };
};
