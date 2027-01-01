import { z } from "zod";

/** One measure, or the reason why the runner could not read it. */
export type Reading<Value> =
  | { status: "ok"; value: Value }
  | { status: "unavailable"; reason: string };

const unavailableSchema = z.object({
  status: z.literal("unavailable"),
  reason: z.string().min(1),
});
const readingOf = <Value extends z.ZodType>(value: Value) =>
  z.discriminatedUnion("status", [z.object({ status: z.literal("ok"), value }), unavailableSchema]);

const bytesSchema = z.number().int().nonnegative();

export const machineDiskRefSchema = z.object({
  /** The same value for one volume, also after a restart of the runner. */
  id: z.string().min(1),
  name: z.string().min(1),
});

export const machineDiskSchema = machineDiskRefSchema.extend({
  space: readingOf(z.object({ freeBytes: bytesSchema, totalBytes: bytesSchema })),
});
export type MachineDisk = z.infer<typeof machineDiskSchema>;

const machineAlertSchema = z.object({
  /** Null when the first good read of the memory or of the disk already had the problem. */
  startedAtMs: z.number().int().nullable(),
  /**
   * The free space of a disk, or the available memory. On Windows, the memory value is the smaller
   * one of the free physical memory and the memory that Windows can still commit. Null when the
   * runner cannot read the value now.
   */
  freeBytes: bytesSchema.nullable(),
});
export const machineAlertsSchema = z.array(
  z.discriminatedUnion("kind", [
    machineAlertSchema.extend({ kind: z.literal("memory") }),
    machineAlertSchema.extend({ kind: z.literal("disk"), disk: machineDiskRefSchema }),
  ]),
);
export type MachineAlert = z.infer<typeof machineAlertsSchema>[number];

/** A folder list that the runner has never read, so it does not know the disks of the list. */
export const unreadFolderListSchema = z.object({
  list: z.enum(["repositories", "windows_drives"]),
  reason: z.string().min(1),
});
export type UnreadFolderList = z.infer<typeof unreadFolderListSchema>;

/** The resources of the machine of one runner. */
export const machineResourcesSchema = z.object({
  cpu: readingOf(z.object({ usedPercent: z.number().min(0).max(100) })),
  memory: readingOf(z.object({ usedBytes: bytesSchema, totalBytes: bytesSchema })),
  /** Unavailable when the system does not report its memory pressure. */
  memoryAlerts: z.discriminatedUnion("status", [
    z.object({ status: z.literal("available") }),
    unavailableSchema,
  ]),
  /** True when the CPU and the memory are those of the WSL virtual machine. */
  wsl: z.boolean(),
  disks: z.array(machineDiskSchema),
  unreadLists: z.array(unreadFolderListSchema),
  alerts: machineAlertsSchema,
});
export type MachineResources = z.infer<typeof machineResourcesSchema>;
