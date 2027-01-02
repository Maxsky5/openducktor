import { z } from "zod";
import {
  agentSessionLiveRefSchema,
  agentSessionRepositoryScopeSchema,
} from "../agent-session-schemas";
import { runtimeKindSchema } from "../agent-runtime-schemas";
import { runtimeProfileIdSchema } from "../runtime-profile-schemas";
import {
  sessionMcpLaunchPlanSchema,
  sessionMcpNoticeSchema,
  sessionMcpServerOverridesSchema,
} from "../session-mcp-schemas";
import { agentSessionModelSelectionSchema } from "../session-schemas";
import { workspaceIdSchema } from "../workspace-id-schemas";
import { runnerIdSchema } from "../runner-id-schemas";
import { hostErrorResponseSchema } from "../host-invoke-failure-schemas";
import { voidOperationResultSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";
import { runtimeQueryAdapterBindingSchema } from "./runtime-operation-schemas";
import { workspaceSessionExternalSchema } from "../workspace-session-command-schemas";

// The runner work of the server that reads the live session adapters or the native session files
// of the runner: runtime admissions of the server, Workspace Session imports, and the native
// metadata of Claude sessions.

const inspectionIdSchema = z.string().trim().min(1);

export const RUNTIME_ADMISSION_OPERATIONS = {
  /**
   * Admits one server control on a runtime profile, as `admit` does on the runner, and holds the
   * admission while the call runs. It sends `admitted` when the profile admits the control, and it
   * fails when the profile admits nothing. A runtime lifecycle action that cancels the admission
   * sends `cancelled` with the error of the cancel, and waits until the server cancels the call. A
   * cancel of the call or a closed link ends the admission.
   */
  "runtimeAdmission.hold": {
    input: z.strictObject({ runtimeProfileId: runtimeProfileIdSchema }),
    result: voidOperationResultSchema,
    event: z.discriminatedUnion("type", [
      z.strictObject({ type: z.literal("admitted") }),
      z.strictObject({ type: z.literal("cancelled"), failure: hostErrorResponseSchema }),
    ]),
    cancellable: true,
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

const scanIdSchema = z.string().trim().min(1);

export const SESSION_IMPORT_OPERATIONS = {
  /** Starts a scan of the root conversations of one workspace checkout on the runtime `adapter`. */
  "sessionImport.openScan": {
    input: z.strictObject({
      adapter: runtimeQueryAdapterBindingSchema,
      runnerId: runnerIdSchema,
      workspaceId: workspaceIdSchema,
    }),
    result: z.strictObject({ scanId: scanIdSchema }),
  },
  /**
   * The next batch of a scan. The rows are the raw metadata of the runtime: the server checks
   * them, so it can name a runtime that returns invalid metadata.
   */
  "sessionImport.readScan": {
    input: z.strictObject({ scanId: scanIdSchema }),
    result: z.strictObject({ done: z.boolean(), sessions: z.array(z.json()) }),
    access: "read",
  },
  /** Stops a scan. A scan that ended already is not an error. */
  "sessionImport.closeScan": {
    input: z.strictObject({ scanId: scanIdSchema }),
    result: voidOperationResultSchema,
  },
  /**
   * Reads one native conversation for an import. The runner keeps the source of the last read
   * until the server attaches or releases it. The server runs one import at a time.
   */
  "sessionImport.inspect": {
    input: z.strictObject({
      adapter: runtimeQueryAdapterBindingSchema,
      request: z.strictObject({
        ...agentSessionLiveRefSchema.shape,
        sessionScope: agentSessionRepositoryScopeSchema,
      }),
    }),
    result: z.strictObject({
      inspectionId: inspectionIdSchema,
      canDispose: z.boolean().optional(),
      metadata: workspaceSessionExternalSchema,
      selectedModel: agentSessionModelSelectionSchema.nullable(),
    }),
    access: "read",
  },
  /** Opens the live session of the source that `sessionImport.inspect` read. */
  "sessionImport.attach": {
    input: z.strictObject({ inspectionId: inspectionIdSchema }),
    result: voidOperationResultSchema,
  },
  /** Releases a source that advertised `canDispose`. An attached source is already free. */
  "sessionImport.dispose": {
    input: z.strictObject({ inspectionId: inspectionIdSchema }),
    result: voidOperationResultSchema,
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

/** The working directory of the native history of one Claude session, or why the read failed. */
const claudeWorkingDirectoryReadSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("read"),
    externalSessionId: z.string().min(1),
    directory: z.string().nullable(),
  }),
  z.strictObject({
    kind: z.literal("failed"),
    externalSessionId: z.string().min(1),
    operation: z.string().min(1),
    message: z.string(),
  }),
]);

export const CLAUDE_SESSION_OPERATIONS = {
  /** Reads the native Claude metadata of each session from the Claude folder of the runner. */
  "claudeSessions.readWorkingDirectories": {
    input: z.strictObject({ externalSessionIds: z.array(z.string().min(1)) }),
    result: z.strictObject({ reads: z.array(claudeWorkingDirectoryReadSchema) }),
    access: "read",
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

/** The overrides of a session in a folder of a workspace checkout on the runner. */
const sessionMcpResolveFields = {
  workspaceId: workspaceIdSchema,
  runtimeKind: runtimeKindSchema,
  runtimeProfileId: runtimeProfileIdSchema.optional(),
  /** Null for a No project session that did not start, because its folder can be missing. */
  sessionDirectory: z.string().min(1).nullable(),
  overrides: sessionMcpServerOverridesSchema.optional(),
};

export const SESSION_MCP_OPERATIONS = {
  /**
   * Checks the overrides of a new session against the native MCP files of its folder. It fails
   * for a server that is gone or locked, unless `inheritedOverrides` has the same value for it.
   */
  "sessionMcp.resolveStrict": {
    input: z.strictObject({
      ...sessionMcpResolveFields,
      inheritedOverrides: sessionMcpServerOverridesSchema.optional(),
    }),
    result: z.strictObject({
      effectiveOverrides: sessionMcpServerOverridesSchema.optional(),
      notices: z.array(sessionMcpNoticeSchema),
      plan: sessionMcpLaunchPlanSchema.optional(),
    }),
    access: "read",
  },
  /** Drops the saved overrides of servers that are gone, and reports them as notices. */
  "sessionMcp.resolveLenient": {
    input: z.strictObject({
      ...sessionMcpResolveFields,
      onRuntimeFailure: z.enum(["fail", "notice"]).optional(),
    }),
    result: z.strictObject({
      prunedOverrides: sessionMcpServerOverridesSchema.optional(),
      changed: z.boolean(),
      notices: z.array(sessionMcpNoticeSchema),
      plan: sessionMcpLaunchPlanSchema.optional(),
    }),
    access: "read",
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
