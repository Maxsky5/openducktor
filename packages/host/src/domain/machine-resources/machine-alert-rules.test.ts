import { describe, expect, test } from "bun:test";
import { GIGABYTE, MEGABYTE } from "@openducktor/core";
import type { MachineMemoryPressure } from "./machine-facts";
import { checkMemory, diskSignal } from "./machine-alert-rules";

test.each([
  // The limit of a large disk is 10 GB, and its end 12.5 GB.
  [9.9, 1000, "start"],
  [10, 1000, "keep"],
  [12.5, 1000, "keep"],
  [12.6, 1000, "end"],
  // The limit of a 100 GB disk is 5 GB, and its end 6.25 GB.
  [4.9, 100, "start"],
  [6, 100, "keep"],
  [6.3, 100, "end"],
] as const)("%d GB free of %d GB gives %s", (free, total, signal) => {
  expect(diskSignal({ freeBytes: free * GIGABYTE, totalBytes: total * GIGABYTE })).toBe(signal);
});

describe("memory", () => {
  const check = (availableBytes: number, pressure: MachineMemoryPressure) =>
    checkMemory({ value: { totalBytes: 16 * GIGABYTE, availableBytes } }, { value: pressure });
  const linux = (fullAvg10: number) => ({ source: "linux_psi", fullAvg10 }) as const;
  const macos = (level: number) => ({ source: "macos_level", level }) as const;
  const windows = (megabytes: number) =>
    ({ source: "windows_commit", availableCommitBytes: megabytes * MEGABYTE }) as const;

  test.each([
    ["stalls with little memory", 1 * GIGABYTE, linux(10), "start"],
    ["stalls with enough memory", 2 * GIGABYTE, linux(50), "end"],
    ["stalls between the limits", 1 * GIGABYTE, linux(4), "keep"],
    ["short stalls with little memory", 1 * GIGABYTE, linux(3.9), "end"],
    ["critical macOS pressure", 8 * GIGABYTE, macos(4), "start"],
    ["macOS warning pressure", 8 * GIGABYTE, macos(2), "end"],
    ["little physical memory", 399 * MEGABYTE, windows(9000), "start"],
    ["a small commit reserve with free memory", 4 * GIGABYTE, windows(399), "start"],
    ["one Windows value between the limits", 4 * GIGABYTE, windows(1000), "keep"],
    ["both Windows values above the end limit", 4 * GIGABYTE, windows(1001), "end"],
  ] as const)("%s", (_name, available, pressure, signal) => {
    expect(check(available, pressure)).toMatchObject({ signal, unavailable: null });
  });

  test("gives the smaller Windows value as the memory that is left", () => {
    expect(check(4 * GIGABYTE, windows(300)).freeBytes).toBe(300 * MEGABYTE);
  });

  test("a failed read or an unknown level gives no signal", () => {
    const memory = { value: { totalBytes: 16 * GIGABYTE, availableBytes: GIGABYTE } };
    expect(checkMemory(memory, { error: "No pressure data." })).toEqual({
      signal: null,
      freeBytes: null,
      unavailable: "No pressure data.",
    });
    expect(checkMemory({ error: "No memory data." }, { value: linux(90) })).toEqual({
      signal: null,
      freeBytes: null,
      unavailable: null,
    });
    expect(check(GIGABYTE, macos(3)).unavailable).toContain("unknown memory pressure level: 3");
  });
});
