import type {
  MachineAlert,
  MachineDisk,
  MachineResources,
  Reading,
  UnreadFolderList,
} from "@openducktor/contracts";
import { formatUsedSize } from "@openducktor/core";
import type { RunnerResourcesState } from "../queries/runner-resources";

type MeasureValue = {
  /** The used part, such as `62%` or `21`. */
  amount: string;
  /** The total, such as `32 GB`. The CPU has none. */
  total: string | undefined;
  /** The used part, from 0 to 1, for a meter. */
  usedShare: number;
};

export type ResourceMeasure = {
  /** Unique among the measures of one machine. */
  key: string;
  /** What it measures. A folder list that the runner never read stands for its disks. */
  kind: "cpu" | "memory" | "disk" | UnreadFolderList["list"];
  label: string;
  content:
    | { kind: "loading" }
    | ({ kind: "value" } & MeasureValue)
    | { kind: "unavailable"; reason: string };
  /** The running problem of this measure. The CPU never has one. */
  alert: MachineAlert | undefined;
};

/** The states that have measures to show. */
export type MeasuredResourcesState = Exclude<
  RunnerResourcesState,
  { kind: "none" | "runner_update_required" }
>;

/** The current resources, or else those of the last good read. */
const knownResourcesOf = (state: MeasuredResourcesState): MachineResources | undefined =>
  state.kind === "ready" ? state.resources : state.last;

const contentOf = <Value>(
  reading: Reading<Value>,
  valueOf: (value: Value) => MeasureValue,
): ResourceMeasure["content"] =>
  reading.status === "ok"
    ? { kind: "value", ...valueOf(reading.value) }
    : { kind: "unavailable", reason: reading.reason };

const memoryAlertOf = (alerts: readonly MachineAlert[]) =>
  alerts.find((alert) => alert.kind === "memory");

const diskAlertOf = (alerts: readonly MachineAlert[], diskId: string): MachineAlert | undefined =>
  alerts.find((alert) => alert.kind === "disk" && alert.disk.id === diskId);

const freeBytesOf = (disk: MachineDisk): number =>
  disk.space.status === "ok" ? disk.space.value.freeBytes : Number.POSITIVE_INFINITY;

/**
 * The disk of a view with room for one: the disk with the least free space among those with an
 * alert, or else among all disks. A disk without a readable value comes last.
 */
const mainMachineDisk = ({
  disks,
  alerts,
}: Pick<MachineResources, "disks" | "alerts">): MachineDisk | undefined => {
  const alerting = disks.filter((disk) => diskAlertOf(alerts, disk.id));
  const candidates = alerting.length > 0 ? alerting : disks;
  return candidates.reduce<MachineDisk | undefined>(
    (least, disk) => (!least || freeBytesOf(disk) < freeBytesOf(least) ? disk : least),
    undefined,
  );
};

const sizeValue = (usedBytes: number, totalBytes: number): MeasureValue => {
  const { used, total } = formatUsedSize(usedBytes, totalBytes);
  return { amount: used, total, usedShare: totalBytes > 0 ? usedBytes / totalBytes : 0 };
};

const diskMeasure = (disk: MachineDisk, { disks, alerts }: MachineResources): ResourceMeasure => ({
  key: `disk:${disk.id}`,
  kind: "disk",
  // One watched disk needs no name.
  label: disks.length > 1 ? disk.name : "Disk",
  content: contentOf(disk.space, ({ freeBytes, totalBytes }) =>
    sizeValue(totalBytes - freeBytes, totalBytes),
  ),
  alert: diskAlertOf(alerts, disk.id),
});

const UNREAD_LIST_LABELS = {
  repositories: "Repositories",
  windows_drives: "Windows drives",
} satisfies Record<UnreadFolderList["list"], string>;

const unreadListMeasures = ({ unreadLists }: MachineResources): ResourceMeasure[] =>
  unreadLists.map(({ list, reason }) => ({
    key: `list:${list}`,
    kind: list,
    label: UNREAD_LIST_LABELS[list],
    content: { kind: "unavailable", reason },
    alert: undefined,
  }));

/** The rows of a machine that never gave its resources. */
const UNKNOWN_ROWS = [
  { key: "cpu", kind: "cpu", label: "CPU" },
  { key: "memory", kind: "memory", label: "Memory" },
  { key: "disk", kind: "disk", label: "Disk" },
] as const;

/**
 * Builds the rows from the last known resources, so a row keeps its place while its value loads or
 * after a failed read. Only current resources show a value.
 */
const measuresOf = (
  state: MeasuredResourcesState,
  build: (resources: MachineResources) => ResourceMeasure[],
): ResourceMeasure[] => {
  if (state.kind === "ready") return build(state.resources);
  const content: ResourceMeasure["content"] =
    state.kind === "failed" ? { kind: "unavailable", reason: state.reason } : { kind: "loading" };
  return state.last
    ? build(state.last).map((measure) => ({ ...measure, content }))
    : UNKNOWN_ROWS.map((row) => ({ ...row, content, alert: undefined }));
};

const loadMeasures = ({ cpu, memory, alerts }: MachineResources): ResourceMeasure[] => [
  {
    key: "cpu",
    kind: "cpu",
    label: "CPU",
    content: contentOf(cpu, ({ usedPercent }) => ({
      amount: `${Math.round(usedPercent)}%`,
      total: undefined,
      usedShare: usedPercent / 100,
    })),
    alert: undefined,
  },
  {
    key: "memory",
    kind: "memory",
    label: "Memory",
    content: contentOf(memory, ({ usedBytes, totalBytes }) => sizeValue(usedBytes, totalBytes)),
    alert: memoryAlertOf(alerts),
  },
];

/** The CPU, the memory, and one disk, for a view with little room. */
export const shortResourceMeasures = (state: MeasuredResourcesState): ResourceMeasure[] =>
  measuresOf(state, (resources) => {
    const main = mainMachineDisk(resources);
    const measures = loadMeasures(resources);
    return main ? [...measures, diskMeasure(main, resources)] : measures;
  });

/** The CPU, the memory, and every watched disk. */
export const fullResourceMeasures = (state: MeasuredResourcesState): ResourceMeasure[] =>
  measuresOf(state, (resources) => [
    ...loadMeasures(resources),
    ...resources.disks.map((disk) => diskMeasure(disk, resources)),
    ...unreadListMeasures(resources),
  ]);

/** A short fact that limits the measures on the page of a runner. `reason` tells why. */
export type ResourceNote = { text: string; reason?: string };

export const resourceNotes = (state: MeasuredResourcesState): ResourceNote[] => {
  const resources = knownResourcesOf(state);
  if (!resources) return [];
  const { wsl, memoryAlerts } = resources;
  const notes: ResourceNote[] = [];
  if (wsl) notes.push({ text: "CPU and memory of WSL" });
  if (memoryAlerts.status === "unavailable")
    notes.push({ text: "No memory alert", reason: memoryAlerts.reason });
  return notes;
};

/** Shows beside the name of the runner. */
export const RUNNER_UPDATE_FOR_RESOURCES = "Update OpenDucktor to see resources.";
