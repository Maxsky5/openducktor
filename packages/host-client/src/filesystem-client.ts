import {
  type WorkspaceFileTreeRefreshInput,
  type WorkspaceFileTreeRefreshResult,
  workspaceFileTreeRefreshInputSchema,
  type DirectoryListing,
  type FilesystemListDirectoryInput,
  filesystemListDirectoryInputSchema,
  filesystemResolvePathInputSchema,
  type WorkspaceFileTree,
  type WorkspaceTextFileReadResult,
  type WorkspaceTextFileReadInput,
  type WorkspaceTextFileWriteInput,
  type WorkspaceTextFileWriteResult,
} from "@openducktor/contracts";
import type { HostCommandInvoke } from "./invoke-utils";
import { z } from "zod";

type WorkspaceFileTreeInput = {
  rootPath: string;
  targetBranch?: string | null;
};

const workspaceFileTreeInputSchema = z.union([
  z.string().transform((rootPath): WorkspaceFileTreeInput => ({ rootPath })),
  z.object({
    rootPath: z.string(),
    targetBranch: z.string().nullable().optional(),
  }),
]);
const filesystemListDirectoryArgsSchema = z.union([
  z.string().transform((path): FilesystemListDirectoryInput => ({ path })),
  filesystemListDirectoryInputSchema,
  z.undefined(),
]);

const normalizeWorkspaceFileTreeInput = (
  input: string | WorkspaceFileTreeInput,
): WorkspaceFileTreeInput => {
  const parsed = workspaceFileTreeInputSchema.parse(input);
  const normalized: WorkspaceFileTreeInput = { rootPath: parsed.rootPath };
  if (parsed.targetBranch !== undefined) {
    normalized.targetBranch = parsed.targetBranch;
  }
  return normalized;
};

const filesystemListDirectory = async (
  invokeFn: HostCommandInvoke,
  input?: string | FilesystemListDirectoryInput,
): Promise<DirectoryListing> => {
  const args = filesystemListDirectoryArgsSchema.parse(input);
  return invokeFn("filesystem_list_directory", args);
};

const filesystemListTree = async (
  invokeFn: HostCommandInvoke,
  input: string | WorkspaceFileTreeInput,
): Promise<WorkspaceFileTree> => {
  const treeInput = normalizeWorkspaceFileTreeInput(input);
  const args: WorkspaceFileTreeInput = {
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

  async filesystemResolvePath(path: string): Promise<string | null> {
    return this.invokeFn(
      "filesystem_resolve_path",
      filesystemResolvePathInputSchema.parse({ path }),
    );
  }

  async filesystemListDirectory(
    input?: string | FilesystemListDirectoryInput,
  ): Promise<DirectoryListing> {
    return filesystemListDirectory(this.invokeFn, input);
  }

  async filesystemListTree(input: string | WorkspaceFileTreeInput): Promise<WorkspaceFileTree> {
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

  async filesystemWriteTextFile(
    input: WorkspaceTextFileWriteInput,
  ): Promise<WorkspaceTextFileWriteResult> {
    return filesystemWriteTextFile(this.invokeFn, input);
  }
}
