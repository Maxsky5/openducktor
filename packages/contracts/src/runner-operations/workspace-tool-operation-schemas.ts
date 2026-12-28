import { z } from "zod";
import { startupStepSchema } from "../session-startup-schemas";
import { agentSessionUserMessagePartSchema } from "../agent-session-control-schemas";
import { voidOperationResultSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";

// The workspace tools of a runner that the server calls: local attachments and terminals. The
// terminals run only on the runner.

const nonEmptyStringSchema = z.string().min(1);

const attachmentPathSchema = z.strictObject({ path: z.string() });

export const ATTACHMENT_OPERATIONS = {
  /** The staged file of an attachment path, as message delivery sends it to an agent. */
  "attachments.resolve": {
    input: attachmentPathSchema,
    result: attachmentPathSchema,
    access: "read",
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

/** The attachment folder of one saved queue entry. */
const queueEntryRefSchema = z.strictObject({
  workspaceId: nonEmptyStringSchema,
  submissionId: nonEmptyStringSchema,
});
const messagePartsSchema = z.array(agentSessionUserMessagePartSchema);

/**
 * The attachment files of the saved message queues of the server. The runner keeps each one next
 * to its staged files, so a delivery copies it back to the stage folder.
 */
export const QUEUE_ATTACHMENT_OPERATIONS = {
  /** Copies staged attachments into the folder of the entry and returns parts that name the copies. */
  "queueAttachments.keep": {
    input: z.strictObject({ entry: queueEntryRefSchema, parts: messagePartsSchema }),
    result: messagePartsSchema,
  },
  /** The attachments that the runner cannot read. */
  "queueAttachments.verify": {
    input: z.strictObject({ parts: messagePartsSchema }),
    result: z.array(z.strictObject({ id: z.string(), name: z.string() })),
    access: "read",
  },
  /** Copies the attachments back to the stage folder, which a delivered message keeps using. */
  "queueAttachments.materialize": {
    input: z.strictObject({ parts: messagePartsSchema }),
    result: messagePartsSchema,
    access: "read",
  },
  /** Deletes the files of the entry that `parts` does not name, and the empty folder. */
  "queueAttachments.prune": {
    input: z.strictObject({ entry: queueEntryRefSchema, parts: messagePartsSchema }),
    result: voidOperationResultSchema,
  },
  "queueAttachments.removeWorkspace": {
    input: z.strictObject({ workspaceId: nonEmptyStringSchema }),
    result: voidOperationResultSchema,
  },
  /** A durable journal peer reconciles one submission at a time after a disconnect. */
  "queueAttachments.list": {
    input: z.strictObject({}),
    result: z.array(queueEntryRefSchema),
    access: "read",
  },
  /** Version 1 peers can still request the original sweep. */
  "queueAttachments.sweep": {
    input: z.strictObject({
      saved: z.array(z.strictObject({ entry: queueEntryRefSchema, parts: messagePartsSchema })),
    }),
    result: voidOperationResultSchema,
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

/**
 * A terminal cleanup sends the terminals that it closed when it holds the cleanup. New terminals of
 * the owner wait while the call runs. A cancel of the call or a closed link ends the cleanup.
 */
const terminalCleanupHold = {
  result: voidOperationResultSchema,
  event: z.strictObject({ closedTerminalIds: z.array(z.string()) }),
  cancellable: true,
} as const;

export const TERMINAL_OPERATIONS = {
  "terminals.inspectWorkspaceActivity": {
    input: z.strictObject({ workspaceId: nonEmptyStringSchema }),
    result: z.strictObject({
      activeTerminalIds: z.array(z.string()),
      unknownTerminalIds: z.array(z.string()),
    }),
    access: "read",
  },
  /** Closes the terminals of the tasks and keeps new terminals of the tasks out. */
  "terminals.acquireTaskCleanup": {
    input: z.strictObject({ workspaceId: nonEmptyStringSchema, taskIds: z.array(z.string()) }),
    ...terminalCleanupHold,
  },
  /** Closes the terminals of a Workspace Session and keeps new terminals of it out. */
  "terminals.acquireWorkspaceSessionCleanup": {
    input: z.strictObject({ workspaceId: nonEmptyStringSchema, sessionId: nonEmptyStringSchema }),
    ...terminalCleanupHold,
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

/** A change of one startup step. Only the ID, the label, and the state are required. */
export const startupStepUpdateSchema = startupStepSchema.extend({
  details: startupStepSchema.shape.details.exactOptional(),
});
