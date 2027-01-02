import { screenshotFileNameSchema } from "../local-image-schemas";
import { z } from "zod";
import { runtimeKindSchema } from "../agent-runtime-schemas";
import { agentSessionLiveRefSchema } from "../agent-session-schemas";
import { repoActionsSchema, workspaceEnvironmentSchema } from "../config-schemas";
import { gitTargetBranchSchema } from "../git-schemas";
import {
  forTransferOwner,
  transferDecisionSchema,
  transferMappingSchema,
  transferModelSchema,
  transferWorktreeSchema,
} from "../runner-transfer-schemas";
import {
  workspaceSessionExecutionTargetSchema,
  workspaceSessionFolderTargetSchema,
} from "../workspace-session-schemas";
import {
  operationFailureResponseSchema,
  voidOperationResultSchema,
  type RunnerLinkOperationSchema,
} from "./runner-operation-base";
import { sessionFolderNameSchema } from "./session-folder-operation-schemas";
import { preparationEventSchema } from "./worktree-start-operation-schemas";

const id = z.string().min(1);
const name = id.regex(/^(?!\.{1,2}$)[^\\/:\0]+$/);
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const branch = z.strictObject({ name: id, tip: oid });
export const transferGitSchema = z.strictObject({
  head: oid,
  attached: z.boolean(),
  branch: branch.nullable(),
  indexCommit: oid,
  worktreeCommit: oid,
  fingerprint: digest,
});
export type TransferGit = z.infer<typeof transferGitSchema>;
export const transferNativeSchema = z.strictObject({
  kind: runtimeKindSchema,
  profileId: id,
  id,
  parentId: id.nullable(),
});
export type TransferNative = z.infer<typeof transferNativeSchema>;
export const transferFileSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("preview"), id: z.uuid() }),
  z.strictObject({ kind: z.literal("screenshot"), id: screenshotFileNameSchema }),
  z.strictObject({ kind: z.literal("queue"), submissionId: name, basename: name }),
  z.strictObject({ kind: z.literal("launch"), attemptId: name, basename: name }),
]);
export type TransferFile = z.infer<typeof transferFileSchema>;
const item = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("pack"), git: transferGitSchema }),
  z.strictObject({
    kind: z.literal("native"),
    session: transferNativeSchema,
    digest,
    replacement: transferModelSchema.optional(),
  }),
  z.strictObject({ kind: z.literal("file"), key: transferFileSchema }),
  /** All files of a session folder, as one POSIX tar stream with pax headers. */
  z.strictObject({ kind: z.literal("folder"), fingerprint: digest }),
]);
export type TransferItem = z.infer<typeof item>;
const side = z.enum(["source", "target"]);
const scope = { moveId: z.uuid(), side };
const transferScope = forTransferOwner(scope);
export type TransferScope = z.infer<typeof transferScope>;
export const transferStreamSchema = forTransferOwner({
  ...scope,
  purpose: z.literal("runner_transfer"),
  item,
  direction: z.enum(["read", "write"]),
});
export const streamReceiptSchema = z.strictObject({
  size: z.int().nonnegative(),
  digest,
  attachmentPath: id.optional(),
});
const inspection = z.strictObject({
  directory: id,
  attached: z.boolean(),
  branchNames: z.array(id),
  branch: branch.nullable(),
  tips: z.array(oid),
  upstream: gitTargetBranchSchema.nullable(),
  managed: z.boolean(),
  terminals: z.array(z.strictObject({ id, title: id })),
  sessions: z.array(transferNativeSchema.extend({ model: transferModelSchema.nullable() })),
  versions: z.array(z.strictObject({ profileId: id, version: id })),
  active: z.array(z.strictObject({ session: agentSessionLiveRefSchema, itemId: id, label: id })),
  issues: z.array(operationFailureResponseSchema),
});
export type TransferInspection = z.infer<typeof inspection>;
export const TRANSFER_OPERATIONS = {
  "transfer.inspect": {
    input: forTransferOwner({
      side,
      sessions: z.array(transferNativeSchema),
      branch: branch.nullable(),
      profileIds: z.array(id),
      sourceTarget: workspaceSessionExecutionTargetSchema.optional(),
      childIds: z.array(id).optional(),
      prepared: z.boolean().optional(),
      branchPrefix: z.string().optional(),
      protectedBranch: id.optional(),
      plannedBranch: id.nullable().optional(),
      /** The target side of a folder move: the name of the new folder. */
      folderName: sessionFolderNameSchema.optional(),
    }),
    result: inspection,
    access: "read",
  },
  "transfer.capture": {
    input: forTransferOwner({
      ...scope,
      sourceTarget: workspaceSessionExecutionTargetSchema.optional(),
      tips: z.array(oid),
      sessions: z.array(transferNativeSchema),
      worktree: transferWorktreeSchema,
    }),
    result: transferGitSchema,
    cancellable: true,
  },
  "transfer.prepare": {
    input: forTransferOwner({
      ...scope,
      repoPath: id,
      copyPaths: z.array(id),
      actions: repoActionsSchema,
      environment: workspaceEnvironmentSchema.optional(),
      profiles: z.array(transferMappingSchema),
      worktree: transferWorktreeSchema,
    }),
    result: voidOperationResultSchema,
    event: preparationEventSchema(
      z.strictObject({ workingDirectory: id, branchName: id.nullable(), terminalIds: z.array(id) }),
    ),
    cancellable: true,
  },
  /** Exports the sessions of a folder move and saves the cleanup plan of its source folder. */
  "transfer.captureFolder": {
    input: forTransferOwner({
      ...scope,
      sourceTarget: workspaceSessionFolderTargetSchema,
      sessions: z.array(transferNativeSchema),
      /** The user confirmed that the source folder stays, because another session uses it. */
      keepsFolder: z.boolean(),
    }),
    result: z.strictObject({ fingerprint: digest }),
    cancellable: true,
  },
  /** Creates the folder that receives the files of a folder move. */
  "transfer.prepareFolder": {
    input: forTransferOwner({
      ...scope,
      folderName: sessionFolderNameSchema,
      profiles: z.array(transferMappingSchema),
    }),
    result: z.strictObject({ workingDirectory: id }),
    cancellable: true,
  },
  "transfer.parts": {
    input: forTransferOwner({
      ...scope,
      files: z.array(transferFileSchema),
      cursor: id.optional(),
    }),
    result: z.strictObject({ items: z.array(item), next: id.nullable() }),
  },
  "transfer.ready": {
    input: transferScope,
    result: z.strictObject({ cursor: z.int().nonnegative() }),
  },
  "transfer.settle": {
    input: forTransferOwner({
      ...scope,
      decision: transferDecisionSchema,

      removal: z
        .strictObject({
          directory: id,
          stage: z.enum(["hooks", "remove"]),
          repoPath: id,
          beforeWorktreeRemoval: z.array(id),
          environment: workspaceEnvironmentSchema.optional(),
          protectedBranch: id.optional(),
        })
        .optional(),
      /** The answer of the server to `requiresRemoval` of a session folder. */
      folder: z.strictObject({ directory: id, action: z.enum(["remove", "keep"]) }).optional(),
    }),
    result: z.strictObject({
      remaining: z.array(id),
      requiresRemoval: z
        .strictObject({
          directory: id,
          branch: id.nullable(),
          worktree: z.boolean(),
          folder: z.literal(true).optional(),
        })
        .optional(),
      failure: operationFailureResponseSchema.optional(),
    }),
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
