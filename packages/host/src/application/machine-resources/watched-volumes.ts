import type { MachineDisk } from "@openducktor/contracts";
import { Effect, Exit, Fiber, Option } from "effect";
import type { MachineFact, MachineVolume } from "../../domain/machine-resources/machine-facts";
import { causeMessage } from "../../effect/host-errors";
import type { WatchedFolder } from "./folder-sources";
import type { MachineResourcesPort } from "../../ports/machine-resources-port";

/** How long a measure waits for a disk. A disk that answers later counts as one without an answer. */
const ANSWER_LIMIT_MS = 1_000;

/** The volume of a folder, or null when the folder does not exist. */
type VolumeFact = MachineFact<MachineVolume | null>;

type FolderState = {
  /** True while a read waits for its disk. Each folder has one at most. */
  waiting: boolean;
  /**
   * The last good read: the volume that names the disk while it cannot be read, or null when the
   * folder did not exist. Undefined before the first good read.
   */
  last: Pick<MachineVolume, "id" | "name"> | null | undefined;
};

const NO_ANSWER: VolumeFact = {
  error: "The disk does not answer. Check that it is connected to this machine.",
};

/** The name of a disk that the system never identified: the Windows drive letter, or the folder. */
const unidentifiedDisk = (folder: string) => {
  const name = /^[a-z]:/i.exec(folder)?.[0].toUpperCase() ?? folder;
  return { id: `folder:${name}`, name };
};

/** Reads the volumes of the watched folders, and gives one disk for the folders of one volume. */
export const createWatchedVolumes = (port: Pick<MachineResourcesPort, "readVolume">) => {
  const states = new Map<string, FolderState>();

  const readFolder = ({ path, unlisted }: WatchedFolder, state: FolderState) =>
    Effect.gen(function* (): Effect.fn.Return<VolumeFact> {
      if (unlisted !== undefined)
        return state.last === null ? { value: null } : { error: unlisted };
      // An earlier measure already waited for this read, so this measure does not.
      if (state.waiting) return NO_ANSWER;
      state.waiting = true;
      const fiber = yield* Effect.forkDetach(
        port.readVolume(path).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              state.waiting = false;
            }),
          ),
        ),
      );
      const answer = yield* Fiber.await(fiber).pipe(Effect.timeoutOption(ANSWER_LIMIT_MS));
      if (Option.isNone(answer)) return NO_ANSWER;
      return Exit.match(answer.value, {
        onSuccess: (value): VolumeFact => ({ value }),
        onFailure: (cause): VolumeFact => ({ error: causeMessage(cause) }),
      });
    });

  return {
    read: (folders: readonly WatchedFolder[]) =>
      Effect.gen(function* () {
        const paths = new Set(folders.map(({ path }) => path));
        for (const path of states.keys()) if (!paths.has(path)) states.delete(path);
        const reads = yield* Effect.forEach(
          folders,
          (folder) => {
            let state = states.get(folder.path);
            if (!state) {
              state = { waiting: false, last: undefined };
              states.set(folder.path, state);
            }
            const folderState = state;
            return readFolder(folder, folderState).pipe(
              Effect.map((read) => ({ folder, state: folderState, read })),
            );
          },
          { concurrency: "unbounded" },
        );
        const disks = new Map<string, MachineDisk>();
        for (const { folder, state, read } of reads) {
          let space: MachineDisk["space"];
          if (read.error === undefined) {
            const volume = read.value;
            state.last = volume && { id: volume.id, name: volume.name };
            if (!volume) continue;
            const { freeBytes, totalBytes } = volume;
            space = { status: "ok", value: { freeBytes, totalBytes } };
          } else space = { status: "unavailable", reason: read.error };
          const { id, name } = state.last ?? unidentifiedDisk(folder.path);
          const disk = disks.get(id);
          if (!disk) {
            disks.set(id, { id, name, space });
            continue;
          }
          // One folder that the host can read is enough to know the space of the volume.
          if (disk.space.status === "unavailable") disk.space = space;
        }
        return [...disks.values()];
      }),
  };
};
