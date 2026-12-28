import { z } from "zod";
import { runtimeKindSchema } from "../agent-runtime-schemas";
import {
  agentFileDiffsSchema,
  agentFileStatusesSchema,
  agentSessionHistorySchema,
  agentSessionTodosSchema,
} from "../agent-engine-schemas";
import { agentFileReferenceSchema } from "../agent-session-event-schemas";
import {
  agentSessionLiveRefSchema,
  runtimeWorkingDirectoryRefSchema,
} from "../agent-session-schemas";
import {
  agentRuntimeLoadSessionDiffInputSchema,
  agentRuntimeLoadSessionHistoryInputSchema,
  agentRuntimeSearchFilesInputSchema,
  policyBoundSessionRefSchema,
} from "../agent-runtime-query-command-contracts";
import { hostRuntimeStatusSchema } from "../host-runtime-schemas";
import { runtimeInstanceSummarySchema } from "../run-schemas";
import { runnerIdSchema } from "../runner-id-schemas";
import { agentSessionRoleSchema } from "../session-schemas";
import { sessionLiveMcpServersResponseSchema } from "../session-mcp-schemas";
import { agentRuntimeCatalogSchema } from "../runtime-catalog-schemas";
import { runtimeProfileIdSchema } from "../runtime-profile-schemas";
import { workspaceIdSchema } from "../workspace-id-schemas";
import { runtimeSessionScopeSchema } from "./live-operation-schemas";
import { voidOperationResultSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";

// The shared runtimes of a runner, the reads of their runtime adapters, and the worktree gates
// that the runtimes take. The server reaches them only through these operations.

const nonEmptyStringSchema = z.string().trim().min(1);

/** A session of a shared runtime, which the runtime stops or probes. */
const runtimeSessionTargetSchema = z.strictObject({
  runtimeKind: runtimeKindSchema,
  runtimeProfileId: runtimeProfileIdSchema,
  externalSessionId: nonEmptyStringSchema,
  workingDirectory: nonEmptyStringSchema,
});

/** The runtime adapter of one started runtime. A read fails when the runtime changed since. */
export const runtimeQueryAdapterBindingSchema = z.strictObject({
  runtimeKind: runtimeKindSchema,
  runtimeProfileId: runtimeProfileIdSchema,
  runtimeId: nonEmptyStringSchema,
});
export type RuntimeQueryAdapterBinding = z.infer<typeof runtimeQueryAdapterBindingSchema>;

/** A policy-bound session read takes the session scope that the host gives a runtime. */
const scopedFields = { sessionScope: runtimeSessionScopeSchema.optional() };
const historyFields = {
  ...scopedFields,
  contextDetail: z.literal("summary").optional(),
  toolPart: z.strictObject({ partId: nonEmptyStringSchema, callId: z.string() }).optional(),
};

const history = agentRuntimeLoadSessionHistoryInputSchema.options;
const todos = policyBoundSessionRefSchema.options;

/** A read of a runtime adapter. The input fields that a read does not take are dropped. */
const queryInput = <Input extends z.ZodType>(input: Input) => z.strictObject({ input });

const runtimeRefInput = z.strictObject({ runtimeProfileId: runtimeProfileIdSchema });

export const RUNTIME_OPERATIONS = {
  "runtime.status": {
    input: runtimeRefInput,
    result: hostRuntimeStatusSchema.nullable(),
    access: "read",
  },
  /** The ready runtime of a profile. It fails with the reason why the runtime is unavailable. */
  "runtime.requireReady": {
    input: runtimeRefInput,
    result: runtimeInstanceSummarySchema,
    access: "read",
  },
  "runtime.probeSessionStatus": {
    input: z.strictObject({ target: runtimeSessionTargetSchema }),
    result: z.strictObject({ supported: z.boolean(), hasLiveSession: z.boolean() }),
    access: "read",
  },
  "runtime.stopSession": {
    input: z.strictObject({ target: runtimeSessionTargetSchema }),
    result: voidOperationResultSchema,
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

const taskSessionRecordSchema = z.strictObject({
  externalSessionId: nonEmptyStringSchema,
  runtimeKind: runtimeKindSchema,
  workingDirectory: nonEmptyStringSchema,
  role: agentSessionRoleSchema,
  runtimeProfileId: runtimeProfileIdSchema.optional(),
});

/**
 * The server data that the runner checks before it reads a session: nothing outside a task, the
 * session records of a task, or the check of a staged handoff.
 */
const sessionAccessSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("direct") }),
  z.strictObject({
    kind: z.literal("task"),
    /** True when the server accepted a handoff to the session of the read. */
    acceptedHandoff: z.boolean(),
    records: z.array(taskSessionRecordSchema),
  }),
  z.strictObject({ kind: z.literal("staged_handoff"), member: z.boolean() }),
]);

// Each read takes the worktree read gate of its directory on the runner, checks the directory,
// resolves the runtime adapter, checks the session, runs the read, and checks the runtime again.
export const RUNTIME_QUERY_OPERATIONS = {
  /** The runtime adapter that serves a runtime profile in a workspace checkout. */
  "runtimeQuery.resolveAdapter": {
    input: z.strictObject({
      scope: z.strictObject({
        runnerId: runnerIdSchema,
        workspaceId: workspaceIdSchema,
        runtimeKind: runtimeKindSchema,
        runtimeProfileId: runtimeProfileIdSchema,
      }),
    }),
    result: runtimeQueryAdapterBindingSchema,
    access: "read",
  },
  /** The catalog of the runtime, with the failed surfaces named for the runtime label. */
  "runtimeQuery.loadRuntimeCatalog": {
    // A read for a session sends its id, so the runner reads the catalog of the profile that owns
    // the session.
    input: queryInput(
      z.object({
        ...runtimeWorkingDirectoryRefSchema.shape,
        externalSessionId: nonEmptyStringSchema.optional(),
        forSubagent: z.literal(true).optional(),
        // A runner that does not know this field returns every surface, with the same models.
        modelsOnly: z.literal(true).optional(),
      }),
    ),
    result: agentRuntimeCatalogSchema,
    access: "read",
  },
  "runtimeQuery.searchFiles": {
    input: queryInput(z.object(agentRuntimeSearchFilesInputSchema.shape)),
    result: z.array(agentFileReferenceSchema),
    access: "read",
  },
  "runtimeQuery.loadSessionHistory": {
    input: z.strictObject({
      input: z.discriminatedUnion("runtimeKind", [
        z.object({ ...history[0].shape, ...historyFields }),
        z.object({ ...history[1].shape, ...historyFields }),
        z.object({ ...history[2].shape, ...historyFields }),
        z.object({ ...history[3].shape, ...historyFields }),
      ]),
      access: sessionAccessSchema,
      /** Returns only this message, so a long history does not cross the link. */
      messageId: z.string().trim().min(1).optional(),
    }),
    result: z.strictObject({
      history: agentSessionHistorySchema,
      /** True when the runtime history shows when each turn ended. */
      exposesCompletionState: z.boolean(),
    }),
    access: "read",
  },
  "runtimeQuery.loadSessionTodos": {
    input: z.strictObject({
      input: z.discriminatedUnion("runtimeKind", [
        z.object({ ...todos[0].shape, ...scopedFields }),
        z.object({ ...todos[1].shape, ...scopedFields }),
        z.object({ ...todos[2].shape, ...scopedFields }),
        z.object({ ...todos[3].shape, ...scopedFields }),
      ]),
      access: sessionAccessSchema,
    }),
    result: agentSessionTodosSchema,
    access: "read",
  },
  "runtimeQuery.loadSessionMcpServers": {
    input: queryInput(z.object(agentSessionLiveRefSchema.shape)),
    result: sessionLiveMcpServersResponseSchema,
    access: "read",
  },
  "runtimeQuery.loadSessionDiff": {
    input: queryInput(z.object(agentRuntimeLoadSessionDiffInputSchema.shape)),
    result: agentFileDiffsSchema,
    access: "read",
  },
  "runtimeQuery.loadFileStatus": {
    input: queryInput(z.object(runtimeWorkingDirectoryRefSchema.shape)),
    result: agentFileStatusesSchema,
    access: "read",
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

export const WORKTREE_GATE_OPERATIONS = {
  /**
   * Holds the worktree gates of `paths` while the call runs, and sends `held` when it holds them. A
   * cancel of the call or a closed link releases the gates. A `write` hold waits for the runtime
   * reads of the paths to end and blocks new ones.
   */
  "worktreeGate.hold": {
    input: z.strictObject({
      paths: z.array(nonEmptyStringSchema).min(1),
      mode: z.enum(["read", "write"]),
    }),
    result: voidOperationResultSchema,
    event: z.strictObject({ type: z.literal("held") }),
    cancellable: true,
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
