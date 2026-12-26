import type { DiffScope } from "../types/diff-scope";
import { z } from "zod";
import type { InlineCommentDraft, InlineCommentSide } from "./inline-comment-draft-store";
import {
  createOwnerRecordCodec,
  decodeOwnerKeyParts,
  nonEmptyStringSchema,
} from "./owner-record-storage";

export type PersistedInlineCommentDraft = Pick<
  InlineCommentDraft,
  | "id"
  | "filePath"
  | "diffScope"
  | "side"
  | "startLine"
  | "endLine"
  | "text"
  | "codeContext"
  | "language"
  | "workingDirectory"
  | "createdAt"
>;

export type InlineCommentDraftStorageIdentity =
  | { workspaceId: string; taskId: string }
  | { workspaceId: string; workspaceSessionId: string };

const INLINE_COMMENT_DRAFT_STORAGE_PREFIX = "openducktor:git-diff-comments:v1";
const WORKSPACE_INLINE_COMMENT_DRAFT_STORAGE_PREFIX =
  "openducktor:git-diff-comments:workspace-session:v1";
export const INLINE_COMMENT_DRAFT_STORAGE_MAX_BYTES = 131_072;

export const toInlineCommentDraftStorageKey = (
  identity: InlineCommentDraftStorageIdentity,
): string => {
  const prefix =
    "taskId" in identity
      ? INLINE_COMMENT_DRAFT_STORAGE_PREFIX
      : WORKSPACE_INLINE_COMMENT_DRAFT_STORAGE_PREFIX;
  const id = "taskId" in identity ? identity.taskId : identity.workspaceSessionId;
  return `${prefix}:${encodeURIComponent(identity.workspaceId)}:${encodeURIComponent(id)}`;
};

const isInlineCommentDraftStorageKey = (key: string): boolean =>
  key.startsWith(`${INLINE_COMMENT_DRAFT_STORAGE_PREFIX}:`) ||
  key.startsWith(`${WORKSPACE_INLINE_COMMENT_DRAFT_STORAGE_PREFIX}:`);

const parseInlineCommentDraftStorageKey = (
  key: string,
): InlineCommentDraftStorageIdentity | null => {
  const session = decodeOwnerKeyParts(key, WORKSPACE_INLINE_COMMENT_DRAFT_STORAGE_PREFIX, 2);
  if (session) return { workspaceId: session[0]!, workspaceSessionId: session[1]! };
  const task = decodeOwnerKeyParts(key, INLINE_COMMENT_DRAFT_STORAGE_PREFIX, 2);
  return task ? { workspaceId: task[0]!, taskId: task[1]! } : null;
};

const DIFF_SCOPES = ["uncommitted", "target"] as const satisfies readonly DiffScope[];
const INLINE_COMMENT_SIDES = ["old", "new"] as const satisfies readonly InlineCommentSide[];

const lineNumberSchema = z.number().int().positive();
const contextLineSchema = z.object({
  lineNumber: lineNumberSchema,
  text: z.string(),
  isSelected: z.boolean(),
});
const persistedCommentSchema = z
  .object({
    id: nonEmptyStringSchema,
    filePath: nonEmptyStringSchema,
    diffScope: z.enum(DIFF_SCOPES),
    side: z.enum(INLINE_COMMENT_SIDES),
    startLine: lineNumberSchema,
    endLine: lineNumberSchema,
    text: nonEmptyStringSchema,
    codeContext: z.array(contextLineSchema),
    language: z.string().nullable(),
    workingDirectory: nonEmptyStringSchema.optional(),
    createdAt: z.number().int().nonnegative(),
  })
  .refine((comment) => comment.startLine <= comment.endLine, {
    message: "Stored git diff comment line range must be ordered.",
  });
const recordFields = {
  version: z.literal(1),
  workspaceId: nonEmptyStringSchema,
  updatedAt: nonEmptyStringSchema,
  comments: z.array(persistedCommentSchema),
};
const taskRecordSchema = z
  .object({ ...recordFields, taskId: nonEmptyStringSchema })
  .transform(({ workspaceId, taskId, updatedAt, comments }) => ({
    identity: { workspaceId, taskId },
    updatedAt,
    items: comments,
  }));
const workspaceRecordSchema = z
  .object({ ...recordFields, workspaceSessionId: nonEmptyStringSchema })
  .transform(({ workspaceId, workspaceSessionId, updatedAt, comments }) => ({
    identity: { workspaceId, workspaceSessionId },
    updatedAt,
    items: comments,
  }));

/** The diff comment storage rules. The comment store saves through it. */
export const inlineCommentDraftCodec = createOwnerRecordCodec<
  InlineCommentDraftStorageIdentity,
  PersistedInlineCommentDraft
>({
  label: "git diff comment",
  maxBytes: INLINE_COMMENT_DRAFT_STORAGE_MAX_BYTES,
  isKey: isInlineCommentDraftStorageKey,
  toKey: toInlineCommentDraftStorageKey,
  parseKey: parseInlineCommentDraftStorageKey,
  toRecord: (identity, updatedAt, comments) => ({ version: 1, ...identity, updatedAt, comments }),
  recordSchema: (identity) => ("taskId" in identity ? taskRecordSchema : workspaceRecordSchema),
});
