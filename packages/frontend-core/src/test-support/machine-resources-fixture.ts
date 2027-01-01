import type { MachineAlert, MachineResources } from "@openducktor/contracts";
import { GIGABYTE } from "@openducktor/core";

/** A healthy Linux machine: 62% CPU, 21 of 32 GB of memory, and 48 GB free on one disk. */
export const machineResourcesFixture = (
  overrides: Partial<MachineResources> = {},
): MachineResources => ({
  cpu: { status: "ok", value: { usedPercent: 62 } },
  memory: { status: "ok", value: { usedBytes: 21 * GIGABYTE, totalBytes: 32 * GIGABYTE } },
  memoryAlerts: { status: "available" },
  wsl: false,
  disks: [machineDiskFixture("/", 48)],
  unreadLists: [],
  alerts: [],
  ...overrides,
});

export const machineDiskFixture = (
  name: string,
  freeGb: number,
): MachineResources["disks"][number] => ({
  id: name,
  name,
  space: { status: "ok", value: { freeBytes: freeGb * GIGABYTE, totalBytes: 500 * GIGABYTE } },
});

export const memoryAlertFixture = (startedAtMs: number | null = 1): MachineAlert => ({
  kind: "memory",
  startedAtMs,
  freeBytes: 2 * GIGABYTE,
});
