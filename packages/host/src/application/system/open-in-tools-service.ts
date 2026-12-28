import {
  SYSTEM_OPEN_IN_TOOL_KINDS,
  type SystemListOpenInToolsRequest,
  type SystemOpenDirectoryInToolRequest,
  type SystemOpenFileRequest,
  type SystemOpenInToolInfo,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  errorMessage,
  type HostOperationErrorAggregate,
  HostPathNotFoundError,
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../effect/host-errors";
import type { OpenInToolsPort, OpenInToolsPortError } from "../../ports/open-in-tools-port";

const OPEN_IN_TOOL_CACHE_TTL_MS = 5 * 60 * 1000;
type OpenInToolsServiceError =
  | HostOperationErrorAggregate
  | HostValidationErrorAggregate
  | OpenInToolsPortError;

export type OpenInToolsService = {
  listOpenInTools(
    input: SystemListOpenInToolsRequest,
  ): Effect.Effect<SystemOpenInToolInfo[], OpenInToolsServiceError>;
  openDirectoryInTool(
    input: SystemOpenDirectoryInToolRequest,
  ): Effect.Effect<void, OpenInToolsServiceError>;
  openFile(input: SystemOpenFileRequest): Effect.Effect<void, OpenInToolsServiceError>;
  openExternalUrl(input: OpenExternalUrlInput): Effect.Effect<void, OpenInToolsServiceError>;
};
type OpenExternalUrlInput = {
  url: string;
};
type CachedOpenInTools = {
  checkedAtMs: number;
  tools: SystemOpenInToolInfo[];
};
const resolveDirectory = (port: OpenInToolsPort, directoryPath: string) =>
  Effect.gen(function* () {
    const canonicalPath = yield* port.canonicalizePath(directoryPath).pipe(
      Effect.mapError(
        (error) =>
          new HostValidationError({
            message: `Directory does not exist: ${directoryPath}`,
            field: "directoryPath",
            cause: error,
          }),
      ),
    );
    if (!(yield* port.isDirectory(canonicalPath))) {
      return yield* Effect.fail(
        new HostValidationError({
          message: `Path is not a directory: ${directoryPath}`,
          field: "directoryPath",
        }),
      );
    }
    return canonicalPath;
  });
const resolveFile = (port: OpenInToolsPort, filePath: string) =>
  Effect.gen(function* () {
    const canonicalPath = yield* port.canonicalizePath(filePath).pipe(
      Effect.mapError((error) =>
        error._tag === "HostPathNotFoundError"
          ? new HostPathNotFoundError({
              operation: error.operation,
              path: filePath,
              message: `The file no longer exists: ${filePath}`,
              cause: error,
            })
          : error,
      ),
    );
    if (!(yield* port.isFile(canonicalPath)))
      return yield* new HostValidationError({
        message: `Path is not a file: ${filePath}`,
        field: "filePath",
      });
    return canonicalPath;
  });
/** Only web pages open outside the app. Another scheme can start a local program. */
const parseExternalUrl = (url: string) =>
  Effect.try({
    try: () => {
      const { protocol, href } = new URL(url);
      if (protocol !== "http:" && protocol !== "https:")
        throw new Error("Only http and https URLs can be opened from OpenDucktor.");
      return href;
    },
    catch: (cause) =>
      new HostValidationError({ field: "url", message: errorMessage(cause), cause }),
  });
export const createOpenInToolsService = (port: OpenInToolsPort): OpenInToolsService => {
  let cache: CachedOpenInTools | null = null;
  return {
    listOpenInTools(input) {
      return Effect.gen(function* () {
        const now = Date.now();
        if (!input.forceRefresh && cache && now - cache.checkedAtMs <= OPEN_IN_TOOL_CACHE_TTL_MS) {
          return cache.tools;
        }
        const tools = yield* port.discoverOpenInTools();
        cache = {
          checkedAtMs: now,
          tools,
        };
        return tools;
      });
    },
    openDirectoryInTool(input) {
      return Effect.gen(function* () {
        const directoryPath = yield* resolveDirectory(port, input.directoryPath);
        yield* port.openDirectoryInTool(directoryPath, input.toolId);
      });
    },
    openFile(input) {
      return Effect.gen(function* () {
        const { target } = input;
        // A file manager shows a file only through `reveal`, which selects it.
        if (target.kind === "tool" && SYSTEM_OPEN_IN_TOOL_KINDS[target.toolId] === "file_manager")
          return yield* new HostValidationError({
            message: "Use reveal to show a file in a file manager.",
            field: "target",
          });
        const filePath = yield* resolveFile(port, input.filePath);
        yield* port.openFile(filePath, target);
      });
    },
    openExternalUrl(input) {
      return Effect.gen(function* () {
        yield* port.openExternalUrl(yield* parseExternalUrl(input.url));
      });
    },
  };
};
