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
  type WorkspaceFileTree,
  type WorkspaceFileTreeInput,
  workspaceFileTreeInputSchema,
  type WorkspaceTextFileReadResult,
  type WorkspaceTextFileReadInput,
  type WorkspaceTextFileWriteInput,
  type WorkspaceTextFileWriteResult,
} from "@openducktor/contracts";
import type { HostCommandInvoke } from "./invoke-utils";

const filesystemListDirectory = async (
  invokeFn: HostCommandInvoke,
  input: FilesystemListDirectoryInput,
): Promise<DirectoryListing> => {
  return invokeFn("filesystem_list_directory", filesystemListDirectoryInputSchema.parse(input));
};

const filesystemListTree = async (
  invokeFn: HostCommandInvoke,
  input: WorkspaceFileTreeInput,
): Promise<WorkspaceFileTree> => {
  const treeInput = workspaceFileTreeInputSchema.parse(input);
  const args: WorkspaceFileTreeInput = {
    runnerId: treeInput.runnerId,
    rootPath: treeInput.rootPath,
  };
  if (treeInput.targetBranch) {
    args.targetBranch = treeInput.targetBranch;
  }
  return invokeFn("filesystem_list_tree", args);
};

const filesystemReadTextFile = async (
  invokeFn: HostCommandInvoke,
  input: WorkspaceTextFileReadInput,
): Promise<WorkspaceTextFileReadResult> => {
  return invokeFn("filesystem_read_text_file", input);
};

const filesystemWriteTextFile = async (
  invokeFn: HostCommandInvoke,
  input: WorkspaceTextFileWriteInput,
): Promise<WorkspaceTextFileWriteResult> => {
  return invokeFn("filesystem_write_text_file", input);
};

export class HostFilesystemClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  async filesystemResolvePath(runnerId: RunnerId, path: string): Promise<string | null> {
    return this.invokeFn(
      "filesystem_resolve_path",
      filesystemResolvePathInputSchema.parse({ runnerId, path }),
    );
  }

  async filesystemListDirectory(input: FilesystemListDirectoryInput): Promise<DirectoryListing> {
    return filesystemListDirectory(this.invokeFn, input);
  }

  async filesystemListTree(input: WorkspaceFileTreeInput): Promise<WorkspaceFileTree> {
    return filesystemListTree(this.invokeFn, input);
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
    return filesystemReadTextFile(this.invokeFn, input);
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
    return filesystemWriteTextFile(this.invokeFn, input);
  }
}
