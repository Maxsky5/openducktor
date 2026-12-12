import { z } from "zod";
import { voidOperationResultSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";

// The operations of the machine file ports of the host: `WorktreeFilePort`, `RepositoryFilesPort`,
// `FilesystemPort`, and the path checks of `SettingsConfigPort`. Each schema has the shape of the
// port type.

const pathInput = z.strictObject({ path: z.string() });

export const WORKTREE_FILE_OPERATIONS = {
  "worktreeFiles.resolveWorktreeRemovalPath": { input: pathInput, result: z.string() },
} satisfies Record<string, RunnerLinkOperationSchema>;

/** The files of a checkout name the canonical root that `repositoryFiles.openCheckout` resolved. */
const checkoutRoot = { root: z.string() };

export const REPOSITORY_FILE_OPERATIONS = {
  "repositoryFiles.openCheckout": {
    input: z.strictObject({ repoPath: z.string() }),
    result: z.object(checkoutRoot),
  },
  "repositoryFiles.readFile": {
    input: z.strictObject({ ...checkoutRoot, relativePath: z.string() }),
    result: z.discriminatedUnion("state", [
      z.object({ state: z.literal("missing") }),
      z.object({ state: z.literal("file"), text: z.string(), revision: z.string() }),
    ]),
  },
  "repositoryFiles.listFiles": {
    input: z.strictObject({ ...checkoutRoot, relativeDirectory: z.string(), suffix: z.string() }),
    result: z.array(z.string()),
  },
  "repositoryFiles.publishFile": {
    input: z.strictObject({
      ...checkoutRoot,
      relativePath: z.string(),
      expectedRevision: z.string(),
      text: z.string(),
    }),
    result: z.object({ revision: z.string() }),
  },
  "repositoryFiles.removeFile": {
    input: z.strictObject({
      ...checkoutRoot,
      relativePath: z.string(),
      expectedRevision: z.string(),
    }),
    result: voidOperationResultSchema,
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

export const FILESYSTEM_OPERATIONS = {
  "filesystem.canonicalize": { input: pathInput, result: z.string() },
  "filesystem.exists": { input: pathInput, result: z.boolean() },
  "filesystem.stat": {
    input: z.strictObject({ path: z.string(), followSymbolicLinks: z.boolean().exactOptional() }),
    result: z.object({
      isDirectory: z.boolean(),
      isFile: z.boolean().exactOptional(),
      size: z.number().exactOptional(),
      mtimeMs: z.number().exactOptional(),
    }),
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
