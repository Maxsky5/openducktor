import { describe, expect, test } from "bun:test";
import type { MachineAlert, MachineDisk, MachineResources } from "@openducktor/contracts";
import {
  machineDiskFixture,
  machineResourcesFixture,
  memoryAlertFixture,
} from "../test-support/machine-resources-fixture";
import { fullResourceMeasures, resourceNotes, shortResourceMeasures } from "./resource-measures";

const ready = (overrides: Partial<MachineResources> = {}) => ({
  kind: "ready" as const,
  resources: machineResourcesFixture(overrides),
});
const textOf = (measures: ReturnType<typeof shortResourceMeasures>) =>
  measures.map(({ label, content }) =>
    content.kind === "value"
      ? [label, content.amount, ...(content.total ? ["/", content.total] : [])].join(" ")
      : `${label} ${content.kind}`,
  );

test("shows the three values of a machine with one disk, without the disk name", () => {
  expect(textOf(shortResourceMeasures(ready()))).toEqual([
    "CPU 62%",
    "Memory 21 / 32 GB",
    "Disk 452 / 500 GB",
  ]);
});

test("names the disks of a machine with several, and shows one of them where room is small", () => {
  const disk = machineDiskFixture("D:", 90);
  const state = ready({
    disks: [machineDiskFixture("C:", 48), disk],
    alerts: [
      {
        kind: "disk",
        disk: { id: "D:", name: "D:" },
        startedAtMs: 1,
        freeBytes: 1,
      },
    ],
  });
  expect(textOf(shortResourceMeasures(state)).at(-1)).toBe("D: 410 / 500 GB");
  expect(textOf(fullResourceMeasures(state)).slice(2)).toEqual([
    "C: 452 / 500 GB",
    "D: 410 / 500 GB",
  ]);
  expect(fullResourceMeasures(state).map(({ alert }) => Boolean(alert))).toEqual([
    false,
    false,
    false,
    true,
  ]);
});

test("a folder list that the runner never read shows its name and its reason", () => {
  const state = ready({ unreadLists: [{ list: "repositories", reason: "No checkouts." }] });
  expect(textOf(fullResourceMeasures(state)).slice(2)).toEqual([
    "Disk 452 / 500 GB",
    "Repositories unavailable",
  ]);
});

describe("without current values", () => {
  const alerts = [{ ...memoryAlertFixture(), freeBytes: null }];
  const last = machineResourcesFixture({
    wsl: true,
    disks: [machineDiskFixture("C:", 200), machineDiskFixture("D:", 20)],
    alerts,
  });
  const reason = "No module.";

  test.each([
    [{ kind: "loading", last }, { kind: "loading" }],
    [
      { kind: "failed", reason, last },
      { kind: "unavailable", reason },
    ],
  ] as const)("a row keeps its disk and its alert, and shows no value: %j", (state, content) => {
    const row = (label: string) => [label, content, label === "Memory" ? alerts[0] : undefined];
    const rowsOf = (measures: ReturnType<typeof shortResourceMeasures>) =>
      measures.map((measure) => [measure.label, measure.content, measure.alert]);
    expect(rowsOf(shortResourceMeasures(state))).toEqual(["CPU", "Memory", "D:"].map(row));
    expect(rowsOf(fullResourceMeasures(state))).toEqual(["CPU", "Memory", "C:", "D:"].map(row));
    expect(resourceNotes(state)).toHaveLength(1);
  });

  test("a machine that never gave its resources has the three basic rows", () => {
    const state = { kind: "failed", reason, last: undefined } as const;
    const rows = ["CPU unavailable", "Memory unavailable", "Disk unavailable"];
    expect(textOf(shortResourceMeasures(state))).toEqual(rows);
    expect(textOf(fullResourceMeasures(state))).toEqual(rows);
    expect(resourceNotes(state)).toEqual([]);
  });
});

describe("the disk of a small view", () => {
  const small = machineDiskFixture("small", 20);
  const large = machineDiskFixture("large", 200);
  const unreadable: MachineDisk = {
    ...machineDiskFixture("unreadable", 0),
    space: { status: "unavailable", reason: "The disk does not answer." },
  };
  const diskAlert = ({ id, name }: MachineDisk): MachineAlert => ({
    kind: "disk",
    disk: { id, name },
    startedAtMs: 1,
    freeBytes: null,
  });

  test.each([
    ["the least free space", [large, small], [], small],
    ["an alert before less free space", [small, large], [diskAlert(large)], large],
    ["the lower disk of two alerts", [large, small], [diskAlert(large), diskAlert(small)], small],
    ["an unreadable disk with an alert", [small, unreadable], [diskAlert(unreadable)], unreadable],
    ["a readable disk before an unreadable one", [unreadable, large], [], large],
    ["an unreadable disk when no other exists", [unreadable], [], unreadable],
  ])("shows %s", (_name, disks, alerts, expected) => {
    expect(shortResourceMeasures(ready({ disks, alerts })).at(-1)?.key).toBe(`disk:${expected.id}`);
  });
});

test("a full CPU has no alert", () => {
  const [cpu] = shortResourceMeasures(
    ready({ cpu: { status: "ok", value: { usedPercent: 100 } } }),
  );
  expect(cpu).toMatchObject({ content: { amount: "100%", usedShare: 1 }, alert: undefined });
});

test("tells what a WSL runner measures and why the memory alert is unavailable", () => {
  expect(resourceNotes(ready())).toEqual([]);
  expect(
    resourceNotes(
      ready({ wsl: true, memoryAlerts: { status: "unavailable", reason: "No pressure data." } }),
    ),
  ).toEqual([
    { text: "CPU and memory of WSL" },
    { text: "No memory alert", reason: "No pressure data." },
  ]);
});
