import {
  type WorkspaceFileTreeRefreshInput,
  type WorkspaceFileTreeRefreshResult,
  workspaceFileTreeRefreshInputSchema,
  type DirectoryListing,
  type FilesystemListDirectoryInput,
  filesystemListDirectoryInputSchema,
  filesystemResolvePathInputSchema,
  type RunnerId,
  type WorkspaceFileDownload,
  type WorkspaceFileDownloadInput,
  workspaceFileDownloadInputSchema,
  type WorkspaceTextFileReadResult,
  type WorkspaceTextFileReadInput,
  type WorkspaceTextFileWriteInput,
  type WorkspaceTextFileWriteResult,
} from "@openducktor/contracts";
import type { HostCommandInvoke } from "./invoke-utils";

export class HostFilesystemClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  async filesystemResolvePath(runnerId: RunnerId, path: string): Promise<string | null> {
    return this.invokeFn(
      "filesystem_resolve_path",
      filesystemResolvePathInputSchema.parse({ runnerId, path }),
    );
  }

  async filesystemListDirectory(input: FilesystemListDirectoryInput): Promise<DirectoryListing> {
    return this.invokeFn(
      "filesystem_list_directory",
      filesystemListDirectoryInputSchema.parse(input),
    );
  }

  async filesystemRefreshTree(
    input: WorkspaceFileTreeRefreshInput,
  ): Promise<WorkspaceFileTreeRefreshResult> {
    return this.invokeFn(
      "filesystem_refresh_tree",
      workspaceFileTreeRefreshInputSchema.parse(input),
    );
  }

  async filesystemReadTextFile(
    input: WorkspaceTextFileReadInput,
  ): Promise<WorkspaceTextFileReadResult> {
    return this.invokeFn("filesystem_read_text_file", input);
  }

  /** Authorizes a download. The result has the `streamId` of the media stream route. */
  async filesystemPrepareFileDownload(
    input: WorkspaceFileDownloadInput,
  ): Promise<WorkspaceFileDownload> {
    return this.invokeFn(
      "filesystem_prepare_file_download",
      workspaceFileDownloadInputSchema.parse(input),
    );
  }

  async filesystemWriteTextFile(
    input: WorkspaceTextFileWriteInput,
  ): Promise<WorkspaceTextFileWriteResult> {
    return this.invokeFn("filesystem_write_text_file", input);
  }
}
