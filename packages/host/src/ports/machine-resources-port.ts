import type { Effect } from "effect";
import type { MachineLoad, MachineVolume } from "../domain/machine-resources/machine-facts";
import type {
  HostDependencyErrorAggregate,
  HostOperationErrorAggregate,
} from "../effect/host-errors";

export type MachineResourcesError = HostDependencyErrorAggregate | HostOperationErrorAggregate;

/** Reads the load and the volumes of the host machine. */
export type MachineResourcesPort = {
  readLoad(): Effect.Effect<MachineLoad, MachineResourcesError>;
  /**
   * Null when the folder does not exist. A disk that does not answer can hold this read for a long
   * time, without an effect on other reads.
   */
  readVolume(path: string): Effect.Effect<MachineVolume | null, MachineResourcesError>;
  /** The mount folders of the Windows drives in WSL, or null on any other system. */
  listWslDrives(): Effect.Effect<readonly string[] | null, MachineResourcesError>;
};
