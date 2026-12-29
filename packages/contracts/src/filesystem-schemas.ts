import { mediaPreviewMimeSchema } from "./media-preview";
import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";
import { gitReadContextSchema } from "./git-schemas";
import { workspaceSessionRefInputSchema } from "./workspace-session-ref-schemas";

export const directoryEntrySchema = z.object({
  name: z.string().min(1),
  path: z.string().min(1),
  isDirectory: z.boolean(),
  isGitRepo: z.boolean(),
});
export type DirectoryEntry = z.infer<typeof directoryEntrySchema>;

export const filesystemListDirectoryInputSchema = z.object({
  runnerId: runnerIdSchema,
  path: z.string().min(1).optional(),
  includeFiles: z.boolean().optional(),
});
export type FilesystemListDirectoryInput = z.infer<typeof filesystemListDirectoryInputSchema>;

export const filesystemResolvePathInputSchema = z
  .object({ runnerId: runnerIdSchema, path: z.string().min(1) })
  .strict();
export const filesystemResolvedPathSchema = z.string().min(1).nullable();

export const directoryListingSchema = z.object({
  currentPath: z.string().min(1),
  currentPathIsGitRepo: z.boolean(),
  parentPath: z.string().nullable(),
  homePath: z.string().nullable(),
  entries: z.array(directoryEntrySchema),
});
export type DirectoryListing = z.infer<typeof directoryListingSchema>;

export const workspaceFileGitStatusSchema = z.enum([
  "added",
  "deleted",
  "modified",
  "renamed",
  "untracked",
  "ignored",
]);
export type WorkspaceFileGitStatus = z.infer<typeof workspaceFileGitStatusSchema>;

export const workspaceFileTreeEntrySchema = z.object({
  path: z.string().min(1),
  kind: z.enum(["directory", "file"]),
  size: z.number().nonnegative().nullable(),
  mtimeMs: z.number().nonnegative().nullable(),
  gitStatus: workspaceFileGitStatusSchema.nullable(),
});
export type WorkspaceFileTreeEntry = z.infer<typeof workspaceFileTreeEntrySchema>;

export const workspaceFileTreeSchema = z.object({
  rootPath: z.string().min(1),
  entries: z.array(workspaceFileTreeEntrySchema),
});
export type WorkspaceFileTree = z.infer<typeof workspaceFileTreeSchema>;

/** A full tree read. A `targetBranch` marks the files that differ from that branch. */
export const workspaceFileTreeInputSchema = z.object({
  runnerId: runnerIdSchema,
  rootPath: z.string().min(1),
  targetBranch: z.string().nullable().optional(),
});
export type WorkspaceFileTreeInput = z.infer<typeof workspaceFileTreeInputSchema>;

const chatFileScopeSchema = z.strictObject({
  kind: z.literal("chat"),
  session: workspaceSessionRefInputSchema,
});

/**
 * A local file can be outside a Git checkout. A chat uses its saved directory. A request
 * without a scope requires a checkout. File actions do not depend on the file tree.
 */
export const workspaceFileScopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("local") }),
  chatFileScopeSchema,
]);
export type WorkspaceFileScope = z.infer<typeof workspaceFileScopeSchema>;
export type ChatFileScope = z.infer<typeof chatFileScopeSchema>;

/** A read during a directory refresh sends its read context to share the Git reads of that refresh. */
export const workspaceTextFileReadInputSchema = z
  .object({
    runnerId: runnerIdSchema,
    rootPath: z.string().min(1),
    relativePath: z.string().min(1),
    mediaPreview: z.literal(true).optional(),
    scope: workspaceFileScopeSchema.optional(),
    readContext: gitReadContextSchema.optional(),
  })
  .strict();
export type WorkspaceTextFileReadInput = z.infer<typeof workspaceTextFileReadInputSchema>;

const workspaceTextFileTextResultSchema = z.object({
  kind: z.literal("text"),
  rootPath: z.string().min(1),
  relativePath: z.string().min(1),
  contents: z.string(),
  size: z.number().nonnegative(),
  mtimeMs: z.number().nonnegative().nullable(),
  revision: z.string().min(1),
});

export const workspaceTextFileReadResultSchema = z.discriminatedUnion("kind", [
  workspaceTextFileTextResultSchema,
  z.object({
    kind: z.literal("image"),
    rootPath: z.string().min(1),
    relativePath: z.string().min(1),
    mime: z.enum([
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
      "image/svg+xml",
      "image/bmp",
      "image/x-icon",
    ]),
    base64: z.string().min(1),
    revision: z.string().min(1),
    size: z.number().nonnegative(),
    mtimeMs: z.number().nonnegative().nullable(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal("media"),
    rootPath: z.string().min(1),
    relativePath: z.string().min(1),
    mime: mediaPreviewMimeSchema,
    // The host channel adds the identifier after the runner authorizes the file.
    streamId: z.uuid().optional(),
    revision: z.string().min(1),
    size: z.number().int().positive(),
    mtimeMs: z.number().nonnegative().nullable(),
  }),
  z.object({
    kind: z.literal("unsupported"),
    rootPath: z.string().min(1),
    relativePath: z.string().min(1),
    reason: z.enum(["binary", "too_large"]),
    message: z.string().min(1),
    size: z.number().nonnegative(),
    mtimeMs: z.number().nonnegative().nullable(),
  }),
]);
export type WorkspaceTextFileReadResult = z.infer<typeof workspaceTextFileReadResultSchema>;

/** Checks access to a file for a download. The host reads no contents and has no size limit. */
export const workspaceFileDownloadInputSchema = z.strictObject({
  runnerId: runnerIdSchema,
  rootPath: z.string().min(1),
  relativePath: z.string().min(1),
  scope: workspaceFileScopeSchema.optional(),
});
export type WorkspaceFileDownloadInput = z.infer<typeof workspaceFileDownloadInputSchema>;

export const workspaceFileDownloadSchema = z.object({
  rootPath: z.string().min(1),
  relativePath: z.string().min(1),
  revision: z.string().min(1),
  size: z.number().int().nonnegative(),
  /** The host channel adds the identifier after the runner authorizes the file. */
  streamId: z.uuid().optional(),
});
export type WorkspaceFileDownload = z.infer<typeof workspaceFileDownloadSchema>;

export const workspaceTextFileWriteInputSchema = z
  .object({
    runnerId: runnerIdSchema,
    rootPath: z.string().min(1),
    relativePath: z.string().min(1),
    contents: z.string(),
    revision: z.string().min(1),
    expectedBranch: z.string().min(1).optional(),
    scope: workspaceFileScopeSchema.optional(),
  })
  .strict();
export type WorkspaceTextFileWriteInput = z.infer<typeof workspaceTextFileWriteInputSchema>;

export const workspaceTextFileWriteResultSchema = workspaceTextFileTextResultSchema.strict();
export type WorkspaceTextFileWriteResult = z.infer<typeof workspaceTextFileWriteResultSchema>;

export const workspaceTextFileWriteFailureCodeSchema = z.enum([
  "invalid_input",
  "path_escape",
  "unavailable_file",
  "unsupported_file",
  "stale_revision",
  "permission_denied",
  "io_failure",
]);
export type WorkspaceTextFileWriteFailureCode = z.infer<
  typeof workspaceTextFileWriteFailureCodeSchema
>;

export const workspaceTextFileWriteFailureSchema = z
  .object({
    code: workspaceTextFileWriteFailureCodeSchema,
    message: z.string().min(1),
    rootPath: z.string().min(1),
    relativePath: z.string().min(1),
  })
  .strict();
export type WorkspaceTextFileWriteFailure = z.infer<typeof workspaceTextFileWriteFailureSchema>;

export const workspaceFileTreeCursorSchema = z
  .object({
    viewId: z.string().min(1),
    revision: z.number().int().nonnegative(),
  })
  .strict();
export type WorkspaceFileTreeCursor = z.infer<typeof workspaceFileTreeCursorSchema>;
export const workspaceFileTreeContextSchema = z
  .object({
    rootPath: z.string().min(1),
    gitDirectory: z.string().min(1),
    branch: z.string().nullable(),
    head: z.string().nullable(),
    targetBranch: z.string().nullable(),
    targetRevision: z.string().nullable(),
    indexVersion: z.string().nullable(),
    sparsePolicy: z.string(),
  })
  .strict();
export type WorkspaceFileTreeContext = z.infer<typeof workspaceFileTreeContextSchema>;
const refreshInputFields = {
  runnerId: runnerIdSchema,
  scope: chatFileScopeSchema.optional(),
  rootPath: z.string().min(1),
  targetBranch: z.string().min(1).optional(),
  refreshId: z.string().min(1).max(128),
};
export const workspaceFileTreeRefreshInputSchema = z.discriminatedUnion("mode", [
  z.object({ ...refreshInputFields, mode: z.literal("full") }).strict(),
  z
    .object({
      ...refreshInputFields,
      mode: z.literal("incremental"),
      base: workspaceFileTreeCursorSchema,
    })
    .strict(),
]);
export type WorkspaceFileTreeRefreshInput = z.infer<typeof workspaceFileTreeRefreshInputSchema>;
const refreshResultFields = {
  rootPath: z.string().min(1),
  context: workspaceFileTreeContextSchema,
  cursor: workspaceFileTreeCursorSchema,
};
export const workspaceFileTreeRefreshResultSchema = z.discriminatedUnion("kind", [
  z
    .object({
      ...refreshResultFields,
      kind: z.literal("snapshot"),
      entries: z.array(workspaceFileTreeEntrySchema),
    })
    .strict(),
  z
    .object({
      ...refreshResultFields,
      kind: z.literal("patch"),
      base: workspaceFileTreeCursorSchema,
      upserts: z.array(workspaceFileTreeEntrySchema),
      removals: z.array(z.string().min(1)),
    })
    .strict(),
  z
    .object({
      ...refreshResultFields,
      kind: z.literal("unchanged"),
      base: workspaceFileTreeCursorSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("reset_required"),
      reason: z.enum(["missing_view", "expired_revision", "context_changed"]),
    })
    .strict(),
]);
export type WorkspaceFileTreeRefreshResult = z.infer<typeof workspaceFileTreeRefreshResultSchema>;

/** A local attachment that the host staged. */
export const stagedLocalAttachmentSchema = z.object({
  path: z.string().refine((path) => path.trim().length > 0),
});
export type StagedLocalAttachment = z.output<typeof stagedLocalAttachmentSchema>;

/** A file that a client copies to a runner, so an agent of that runner can read it. */
export const localAttachmentStageInputSchema = z.strictObject({
  runnerId: runnerIdSchema,
  name: z.string(),
  mime: z.string().optional(),
  base64Data: z.string(),
});
export type LocalAttachmentStageInput = z.infer<typeof localAttachmentStageInputSchema>;

/** A file of a runner that an agent message names. */
export const localAttachmentPathInputSchema = z.strictObject({
  runnerId: runnerIdSchema,
  path: z.string(),
});
export type LocalAttachmentPathInput = z.infer<typeof localAttachmentPathInputSchema>;
