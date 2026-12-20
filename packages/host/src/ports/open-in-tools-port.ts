import type {
  SystemOpenFileTarget,
  SystemOpenInToolId,
  SystemOpenInToolInfo,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type {
  HostDependencyErrorAggregate,
  HostOperationErrorAggregate,
  HostPathAccessErrorAggregate,
  HostPathNotFoundErrorAggregate,
  HostValidationErrorAggregate,
} from "../effect/host-errors";

export type OpenInToolsPortError =
  | HostDependencyErrorAggregate
  | HostOperationErrorAggregate
  | HostPathAccessErrorAggregate
  | HostPathNotFoundErrorAggregate
  | HostValidationErrorAggregate;

export type OpenInToolsPort = {
  canonicalizePath(
    inputPath: string,
  ): Effect.Effect<
    string,
    HostOperationErrorAggregate | HostPathAccessErrorAggregate | HostPathNotFoundErrorAggregate
  >;
  isDirectory(
    directoryPath: string,
  ): Effect.Effect<boolean, HostOperationErrorAggregate | HostPathAccessErrorAggregate>;
  isFile(
    filePath: string,
  ): Effect.Effect<boolean, HostOperationErrorAggregate | HostPathAccessErrorAggregate>;
  discoverOpenInTools(): Effect.Effect<SystemOpenInToolInfo[], OpenInToolsPortError>;
  openDirectoryInTool(
    directoryPath: string,
    toolId: SystemOpenInToolId,
  ): Effect.Effect<void, OpenInToolsPortError>;
  /** Opens a canonical file path. A terminal tool opens in the folder of the file. */
  openFile(
    filePath: string,
    target: SystemOpenFileTarget,
  ): Effect.Effect<void, OpenInToolsPortError>;
  openExternalUrl(url: string): Effect.Effect<void, OpenInToolsPortError>;
};
