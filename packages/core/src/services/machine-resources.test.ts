import { describe, expect, test } from "bun:test";
import type { MachineAlert, MachineDisk } from "@openducktor/contracts";
import {
  formatMachineSize,
  formatUsedSize,
  GIGABYTE,
  machineAlertMessage,
  machineAlertSummary,
  MEGABYTE,
} from "./machine-resources";

const disk = (id: string, freeGb: number | null): MachineDisk => ({
  id,
  name: id,
  space:
    freeGb === null
      ? { status: "unavailable", reason: "The disk does not answer." }
      : { status: "ok", value: { freeBytes: freeGb * GIGABYTE, totalBytes: 500 * GIGABYTE } },
});
const diskAlert = ({ id, name }: MachineDisk, freeBytes: number | null): MachineAlert => ({
  kind: "disk",
  disk: { id, name },
  startedAtMs: 1,
  freeBytes,
});

describe("machine sizes", () => {
  test.each([
    [350 * MEGABYTE, "350 MB"],
    [9.44 * GIGABYTE, "9.4 GB"],
    [9.97 * GIGABYTE, "10 GB"],
    [48 * GIGABYTE, "48 GB"],
    [1.8 * 1024 * GIGABYTE, "1.8 TB"],
    [999 * GIGABYTE, "999 GB"],
    [1007 * GIGABYTE, "1 TB"],
    [0, "0 MB"],
  ])("shows %d bytes as %s", (bytes, text) => {
    expect(formatMachineSize(bytes)).toBe(text);
  });

  test.each([
    [21 * GIGABYTE, 32 * GIGABYTE, "21 / 32 GB"],
    [9 * GIGABYTE, 16 * GIGABYTE, "9.0 / 16 GB"],
    [92 * GIGABYTE, 1007 * GIGABYTE, "92 GB / 1 TB"],
    [0, 16 * GIGABYTE, "0 MB / 16 GB"],
  ])("shows %d of %d bytes as %s", (usedBytes, totalBytes, text) => {
    const { used, total } = formatUsedSize(usedBytes, totalBytes);
    expect(`${used} / ${total}`).toBe(text);
  });
});

describe("machine alerts", () => {
  const memory: MachineAlert = { kind: "memory", startedAtMs: 1, freeBytes: 350 * MEGABYTE };
  const full = disk("C:", 4);

  test.each([
    [diskAlert(full, 4 * GIGABYTE), "C: on Tower is almost full.", "C: on Tower has 4 GB left."],
    [memory, "Tower is low on memory.", "Tower has 350 MB left."],
    [{ ...memory, freeBytes: null }, "Tower is low on memory.", "Tower is low on memory."],
  ])("names the problem, and what is left", (alert, summary, message) => {
    expect(machineAlertSummary(alert, "Tower")).toBe(summary);
    expect(machineAlertMessage(alert, "Tower")).toBe(message);
  });
});
