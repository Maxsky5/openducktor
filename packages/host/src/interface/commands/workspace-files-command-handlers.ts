import {
  workspaceFileDownloadInputSchema,
  workspaceFileTreeRefreshInputSchema,
  workspaceTextFileReadInputSchema,
  workspaceTextFileWriteInputSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { WorkspaceFilesService } from "../../application/filesystem/workspace-files-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { decodeCommandInput, parseCommandInput } from "./command-inputs";

export const createWorkspaceFilesCommandHandlers = <E>(
  workspaceFilesService: WorkspaceFilesService<E>,
) =>
  ({
    filesystem_refresh_tree: (args) =>
      workspaceFilesService.refreshTree(
        parseCommandInput(workspaceFileTreeRefreshInputSchema, args, "filesystem_refresh_tree"),
      ),
    filesystem_read_text_file: (args) =>
      workspaceFilesService.readTextFile(
        parseCommandInput(workspaceTextFileReadInputSchema, args, "filesystem_read_text_file"),
      ),
    filesystem_prepare_file_download: (args) =>
      decodeCommandInput(
        workspaceFileDownloadInputSchema,
        args,
        "filesystem_prepare_file_download",
      ).pipe(Effect.flatMap((input) => workspaceFilesService.prepareDownload(input))),
    filesystem_write_text_file: (args) =>
      workspaceFilesService.writeTextFile(
        parseCommandInput(workspaceTextFileWriteInputSchema, args, "filesystem_write_text_file"),
      ),
  }) satisfies HostCommandHandlerDefinitions;
