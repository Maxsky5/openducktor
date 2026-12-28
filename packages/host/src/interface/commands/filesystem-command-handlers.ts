import {
  filesystemListDirectoryInputSchema,
  filesystemResolvePathInputSchema,
} from "@openducktor/contracts";
import type { FilesystemService } from "../../application/filesystem/filesystem-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { parseCommandInput } from "./command-inputs";

export const createFilesystemCommandHandlers = (filesystemService: FilesystemService) =>
  ({
    filesystem_resolve_path: (args) =>
      filesystemService.resolvePath(
        parseCommandInput(filesystemResolvePathInputSchema, args, "filesystem_resolve_path").path,
      ),
    filesystem_list_directory: (args) =>
      filesystemService.listDirectory(
        parseCommandInput(filesystemListDirectoryInputSchema, args, "filesystem_list_directory"),
      ),
  }) satisfies HostCommandHandlerDefinitions;
