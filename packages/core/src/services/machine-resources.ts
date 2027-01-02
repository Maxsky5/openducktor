import type { MachineAlert } from "@openducktor/contracts";

/** The units of the alert limits: 1 MB is 1024² bytes, and 1 GB is 1024³ bytes. */
export const MEGABYTE = 1024 ** 2;
export const GIGABYTE = 1024 ** 3;

const UNITS = [
  ["TB", 1024 ** 4],
  ["GB", GIGABYTE],
  ["MB", MEGABYTE],
] as const;
const SMALLEST_UNIT = UNITS[2];

/** A size of 1000 takes the next unit, so a disk of 1007 GB shows `1 TB`. */
const unitOf = (bytes: number) =>
  UNITS.find(([, size]) => bytes >= (size / 1024) * 1000) ?? SMALLEST_UNIT;

/** One decimal below 10, so a nearly full disk shows `9.4` and not `9`. */
const countOf = (bytes: number, unitSize: number): number => {
  const count = bytes / unitSize;
  return count < 9.95 ? Math.round(count * 10) / 10 : Math.round(count);
};

/** A size of the machine, such as `48 GB`. A machine with 32 GB of memory shows `32 GB`. */
export const formatMachineSize = (bytes: number): string => {
  const [unit, size] = unitOf(bytes);
  return `${countOf(bytes, size)} ${unit}`;
};

/**
 * A used part and its total, such as `21` and `32 GB`. The used part has a unit only when it is
 * another one, such as `94 GB` and `1 TB`. It keeps one decimal below 10, so a value that changes
 * keeps its width.
 */
export const formatUsedSize = (usedBytes: number, totalBytes: number) => {
  const [unit, size] = unitOf(usedBytes);
  const [totalUnit] = unitOf(totalBytes);
  const count = usedBytes / size;
  const used = count > 0 && count < 9.95 ? count.toFixed(1) : `${Math.round(count)}`;
  return {
    used: unit === totalUnit ? used : `${used} ${unit}`,
    total: formatMachineSize(totalBytes),
  };
};

/** The problem of an alert on its machine: the memory, or one disk. */
export const machineAlertKey = (alert: MachineAlert): string =>
  alert.kind === "memory" ? "memory" : `disk:${alert.disk.id}`;

/** What has the problem: the machine for its memory, or one of its disks. */
const placeOf = (alert: MachineAlert, runnerName: string): string =>
  alert.kind === "memory" ? runnerName : `${alert.disk.name} on ${runnerName}`;

/** The problem of an alert in one sentence, such as `Tower is low on memory.` */
export const machineAlertSummary = (alert: MachineAlert, runnerName: string): string =>
  `${placeOf(alert, runnerName)} is ${alert.kind === "memory" ? "low on memory" : "almost full"}.`;

/** What is left, for a notification whose title names the problem. */
export const machineAlertMessage = (alert: MachineAlert, runnerName: string): string =>
  alert.freeBytes === null
    ? machineAlertSummary(alert, runnerName)
    : `${placeOf(alert, runnerName)} has ${formatMachineSize(alert.freeBytes)} left.`;
