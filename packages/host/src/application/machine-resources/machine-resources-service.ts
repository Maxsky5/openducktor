import type { MachineResources } from "@openducktor/contracts";
import { Clock, Effect } from "effect";
import type { MachineFact } from "../../domain/machine-resources/machine-facts";
import { checkMemory } from "../../domain/machine-resources/machine-alert-rules";
import { type HostError, toHostOperationError } from "../../effect/host-errors";
import { createSerialLane } from "../../effect/serial-gate";
import type { MachineResourcesPort } from "../../ports/machine-resources-port";
import type { RunnerWorkspaceCheckoutsPort } from "../../ports/workspace-checkouts-port";
import type { WorktreeBasesPort } from "../../ports/worktree-bases-port";
import { createCpuUsage } from "./cpu-usage";
import { createFolderSource, joinFolders } from "./folder-sources";
import { createMachineAlerts } from "./machine-alerts";
import { createWatchedVolumes } from "./watched-volumes";

/** Readers within this time share one measure, so more readers do not add work. */
const SHARED_MS = 1_000;

const factOf = <Value>(work: Effect.Effect<Value, HostError>): Effect.Effect<MachineFact<Value>> =>
  Effect.match(work, {
    onSuccess: (value) => ({ value }),
    onFailure: ({ message }) => ({ error: message }),
  });

type MachineResourcesServiceDependencies = {
  port: MachineResourcesPort;
  checkouts: Pick<RunnerWorkspaceCheckoutsPort, "list">;
  worktreeBases: Pick<WorktreeBasesPort, "managedRoots">;
  /** The folder of the OpenDucktor data on this machine. */
  configRoot: string;
};

/**
 * Measures the machine of the runner and decides when its alerts start and end. It measures only
 * when a client or the server reads, and it keeps its state in memory.
 */
export const createMachineResourcesService = ({
  port,
  checkouts,
  worktreeBases,
  configRoot,
}: MachineResourcesServiceDependencies) => {
  const lane = createSerialLane();
  const cpuUsage = createCpuUsage(port);
  const volumes = createWatchedVolumes(port);
  const alerts = createMachineAlerts();
  let last: { startedAtMs: number; resources: MachineResources } | null = null;

  const repositories = createFolderSource("repositories");
  const wslDisks = createFolderSource("windows_drives");
  let wsl = false;

  const workFolders = Effect.flatMap(checkouts.list(), (records) =>
    Effect.try({
      try: () =>
        records.flatMap((checkout) => [
          checkout.repoPath,
          ...worktreeBases.managedRoots(checkout, checkout.repoPath),
        ]),
      catch: (cause) => toHostOperationError(cause, "machineResources.folders"),
    }),
  );

  /** Lists the folders to watch. A list that fails keeps its disks, and the others still count. */
  const watchedFolders = Effect.gen(function* () {
    const [work, drives] = yield* Effect.all([factOf(workFolders), factOf(port.listWslDrives())], {
      concurrency: "unbounded",
    });
    if (drives.value !== undefined) wsl = drives.value !== null;
    return joinFolders([
      { folders: [{ path: configRoot }], unreadLists: [] },
      repositories(work),
      // The disk of WSL counts also when every folder is on a Windows drive.
      wslDisks(
        drives.value === undefined ? drives : { value: drives.value ? ["/", ...drives.value] : [] },
      ),
    ]);
  });

  const measure = Effect.gen(function* () {
    const load = yield* port.readLoad();
    const readDisks = Effect.gen(function* () {
      const { folders, unreadLists } = yield* watchedFolders;
      return { disks: yield* volumes.read(folders), unreadLists: [...unreadLists] };
    });
    const [cpu, { disks, unreadLists }] = yield* Effect.all([cpuUsage.read(load), readDisks], {
      concurrency: "unbounded",
    });
    const memoryCheck = checkMemory(load.memory, load.memoryPressure);
    const memory = load.memory.value;
    return {
      cpu,
      memory: memory
        ? {
            status: "ok",
            value: {
              usedBytes: memory.totalBytes - memory.availableBytes,
              totalBytes: memory.totalBytes,
            },
          }
        : { status: "unavailable", reason: load.memory.error },
      memoryAlerts:
        memoryCheck.unavailable === null
          ? { status: "available" }
          : { status: "unavailable", reason: memoryCheck.unavailable },
      wsl,
      disks,
      unreadLists,
      alerts: alerts.update(memoryCheck, disks, yield* Clock.currentTimeMillis),
    } satisfies MachineResources;
  });

  return {
    read: (): Effect.Effect<MachineResources, HostError> =>
      lane.run(
        Effect.gen(function* () {
          const startedAtMs = yield* Clock.currentTimeMillis;
          if (last && startedAtMs - last.startedAtMs <= SHARED_MS) return last.resources;
          const resources = yield* measure;
          last = { startedAtMs, resources };
          return resources;
        }),
      ),
  };
};

export type MachineResourcesService = ReturnType<typeof createMachineResourcesService>;
