import { z } from "zod";
import { voidOperationResultSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";

// The operations of the machine file ports of the host: `WorktreeFilePort`, `RepositoryFilesPort`,
// `FilesystemPort`, and the path checks of `SettingsConfigPort`. Each schema has the shape of the
// port type.

const pathInput = z.strictObject({ path: z.string() });

export const WORKTREE_FILE_OPERATIONS = {
  "worktreeFiles.resolveWorktreeRemovalPath": {
    input: pathInput,
    result: z.string(),
    access: "read",
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

/** The files of a checkout name the canonical root that `repositoryFiles.openCheckout` resolved. */
const checkoutRoot = { root: z.string() };

export const REPOSITORY_FILE_OPERATIONS = {
  "repositoryFiles.openCheckout": {
    input: z.strictObject({ repoPath: z.string() }),
    result: z.object(checkoutRoot),
    access: "read",
  },
  "repositoryFiles.readFile": {
    input: z.strictObject({ ...checkoutRoot, relativePath: z.string() }),
    result: z.discriminatedUnion("state", [
      z.object({ state: z.literal("missing") }),
      z.object({ state: z.literal("file"), text: z.string(), revision: z.string() }),
    ]),
    access: "read",
  },
  "repositoryFiles.listFiles": {
    input: z.strictObject({ ...checkoutRoot, relativeDirectory: z.string(), suffix: z.string() }),
    result: z.array(z.string()),
    access: "read",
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
  "filesystem.sessionEntry": {
    input: z.strictObject({ workingDirectory: z.string().min(1), path: z.string().min(1) }),
    result: z.object({ path: z.string(), directory: z.boolean() }).nullable(),
    access: "read",
  },
  "filesystem.canonicalize": { input: pathInput, result: z.string(), access: "read" },
  "filesystem.exists": { input: pathInput, result: z.boolean(), access: "read" },
  "filesystem.stat": {
    input: z.strictObject({ path: z.string(), followSymbolicLinks: z.boolean().exactOptional() }),
    result: z.object({
      isDirectory: z.boolean(),
      isFile: z.boolean().exactOptional(),
      size: z.number().exactOptional(),
      mtimeMs: z.number().exactOptional(),
    }),
    access: "read",
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
