import { z } from "zod";
import { agentAssetMcpConnectionStateSchema } from "./agent-asset-schemas";
import { runtimeKindSchema } from "./agent-runtime-schemas";
import { agentRoleSchema } from "./agent-workflow-schemas";
import { isManagedOdtMcpServerName } from "./odt-tool-names";
import { runnerIdSchema } from "./runner-id-schemas";
import { runtimeProfileIdSchema } from "./runtime-profile-schemas";
import type { SchemaCommandContract } from "./schema-command-contract";
import { workspaceRefSchema } from "./workspace-id-schemas";

export const RESERVED_SESSION_MCP_MESSAGE = "OpenDucktor's managed MCP servers cannot be toggled.";

/** Explicit per-session MCP server overrides relative to the runtime's native defaults. */
export const sessionMcpServerOverridesSchema = z
  .record(z.string().min(1), z.boolean())
  .refine(
    (overrides) => !Object.keys(overrides).some(isManagedOdtMcpServerName),
    RESERVED_SESSION_MCP_MESSAGE,
  );
export type SessionMcpServerOverrides = z.infer<typeof sessionMcpServerOverridesSchema>;

/** A non-blocking notice reported when a saved MCP override cannot apply on resume or fork. */
export const sessionMcpNoticeSchema = z.strictObject({
  serverName: z.string().min(1),
  reason: z.string().min(1),
});
export type SessionMcpNotice = z.infer<typeof sessionMcpNoticeSchema>;

/**
 * The MCP server changes that a runtime applies when it starts, resumes, or forks a session. A
 * definition is the native JSON entry of an enabled server.
 */
export const sessionMcpLaunchPlanSchema = z.strictObject({
  overrides: z.array(
    z.strictObject({
      name: z.string().min(1),
      enabled: z.boolean(),
      definition: z.record(z.string(), z.json()).nullable(),
    }),
  ),
  onRuntimeFailure: z.enum(["fail", "notice"]),
});
export type SessionMcpLaunchPlan = z.infer<typeof sessionMcpLaunchPlanSchema>;

export const sessionMcpSettingsActionSchema = z.enum(["agent_assets"]);
export type SessionMcpSettingsAction = z.infer<typeof sessionMcpSettingsActionSchema>;

export const sessionMcpServerOptionSchema = z.strictObject({
  name: z.string().min(1),
  defaultEnabled: z.boolean(),
  lockedReason: z.string().min(1).nullable(),
  settingsAction: sessionMcpSettingsActionSchema.nullable(),
});
export type SessionMcpServerOption = z.infer<typeof sessionMcpServerOptionSchema>;

export const sessionMcpOptionsTargetSchema = z.union([
  z.strictObject({ workingDirectory: z.string().min(1).nullable() }),
  z.strictObject({ taskId: z.string().min(1), role: agentRoleSchema }),
]);
export type SessionMcpOptionsTarget = z.infer<typeof sessionMcpOptionsTargetSchema>;

export const sessionMcpOptionsInputSchema = z.strictObject({
  /** The runner that reads the native MCP files of the session folder. */
  runnerId: runnerIdSchema,
  workspace: workspaceRefSchema,
  runtimeKind: runtimeKindSchema,
  runtimeProfileId: runtimeProfileIdSchema.optional(),
  target: sessionMcpOptionsTargetSchema,
});
export type SessionMcpOptionsInput = z.infer<typeof sessionMcpOptionsInputSchema>;

export const sessionMcpOptionsResponseSchema = z.strictObject({
  runtimeKind: runtimeKindSchema,
  workingDirectory: z.string().min(1),
  servers: z.array(sessionMcpServerOptionSchema),
  note: z.string().min(1).nullable(),
});
export type SessionMcpOptionsResponse = z.infer<typeof sessionMcpOptionsResponseSchema>;

export const sessionLiveMcpServerSchema = z.strictObject({
  name: z.string().min(1),
  state: agentAssetMcpConnectionStateSchema,
  hiddenForSession: z.boolean(),
  error: z.string().nullable(),
});
export type SessionLiveMcpServer = z.infer<typeof sessionLiveMcpServerSchema>;

export const sessionLiveMcpServersResponseSchema = z.discriminatedUnion("availability", [
  z.strictObject({
    availability: z.literal("live"),
    note: z.string().min(1).nullable(),
    servers: z.array(sessionLiveMcpServerSchema),
  }),
  z.strictObject({
    availability: z.literal("not_live"),
  }),
]);
export type SessionLiveMcpServersResponse = z.infer<typeof sessionLiveMcpServersResponseSchema>;

export const SESSION_MCP_COMMAND_CONTRACTS = {
  options: {
    command: "session_mcp_options",
    inputSchema: sessionMcpOptionsInputSchema,
    responseSchema: sessionMcpOptionsResponseSchema,
  },
} as const satisfies Record<string, SchemaCommandContract>;
