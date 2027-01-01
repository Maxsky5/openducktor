/** One fact that the system reports, or the reason why it did not. */
export type MachineFact<Value> =
  | { value: Value; error?: undefined }
  | { error: string; value?: undefined };

export type MachineCpuTicks = { busy: number; total: number };
export type MachineMemory = { totalBytes: number; availableBytes: number };
/** How the system tells that it runs out of memory. */
export type MachineMemoryPressure =
  /** The percentage of the last 10 seconds in which all active processes waited for memory. */
  | { source: "linux_psi"; fullAvg10: number }
  /** 1 for normal, 2 for warning, and 4 for critical. */
  | { source: "macos_level"; level: number }
  /** The memory that Windows can still commit. */
  | { source: "windows_commit"; availableCommitBytes: number };

export type MachineLoad = {
  /** The time of all processors since the system started. Two reads give the use between them. */
  cpuTicks: MachineFact<MachineCpuTicks>;
  /** `availableBytes` includes what the system can reclaim at once, such as its file cache. */
  memory: MachineFact<MachineMemory>;
  memoryPressure: MachineFact<MachineMemoryPressure>;
};

/** The volume that holds a folder, with the space that the host account can use. */
export type MachineVolume = { id: string; name: string; freeBytes: number; totalBytes: number };
