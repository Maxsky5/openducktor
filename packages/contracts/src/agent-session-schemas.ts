import { z } from "zod";
import type { SubagentActivation } from "./subagent-policy-schemas";
import { repoRuntimeRefSchema, runtimeKindSchema } from "./agent-runtime-schemas";
import { agentRoleSchema } from "./agent-workflow-schemas";
import { runtimeProfileIdSchema } from "./runtime-profile-schemas";
import { workspaceIdSchema } from "./workspace-id-schemas";
import type { BuiltinWorkspaceSessionRoleId } from "./workspace-session-builtin-roles";

const nonEmptyStringSchema = z.string().trim().min(1);

export const runtimeWorkingDirectoryRefSchema = repoRuntimeRefSchema
  .extend({
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    workingDirectory: nonEmptyStringSchema,
  })
  .strict();
export type RuntimeWorkingDirectoryRef = z.infer<typeof runtimeWorkingDirectoryRefSchema>;

export const agentSessionLiveRefSchema = runtimeWorkingDirectoryRefSchema
  .extend({
    externalSessionId: nonEmptyStringSchema,
  })
  .strict();
export type AgentSessionLiveRef = z.infer<typeof agentSessionLiveRefSchema>;

export const agentSessionForkPointSchema = z.strictObject({ messageId: nonEmptyStringSchema });
export type AgentSessionForkPoint = z.infer<typeof agentSessionForkPointSchema>;

export const agentSessionWorkflowScopeSchema = z
  .object({
    kind: z.literal("workflow"),
    workspaceId: workspaceIdSchema,
    taskId: nonEmptyStringSchema,
    role: agentRoleSchema,
  })
  .strict();
export type AgentSessionWorkflowScope = z.infer<typeof agentSessionWorkflowScopeSchema>;

export const agentSessionRepositoryScopeSchema = z
  .object({
    kind: z.literal("repository"),
    workspaceId: workspaceIdSchema,
    /**
     * Workspace Session title for the runtime session.
     * When absent, the runtime session keeps its current title.
     * Mirrors the durable title, which can come from an imported conversation and
     * can be longer than a manual title.
     */
    title: z.string().trim().min(1).optional(),
  })
  .strict();
export type AgentSessionRepositoryScope = z.infer<typeof agentSessionRepositoryScopeSchema>;

export const agentSessionScopeSchema = z.discriminatedUnion("kind", [
  agentSessionWorkflowScopeSchema,
  agentSessionRepositoryScopeSchema,
]);
export type AgentSessionScope = z.infer<typeof agentSessionScopeSchema>;

/**
 * The scope of a Workspace Session that the host gives a runtime. The host reads `builtinRole`
 * from the saved role snapshot. A client scope has no `builtinRole`, so a client cannot claim a
 * built-in role. This scope never crosses the host boundary.
 */
export type RuntimeSessionRepositoryScope = AgentSessionRepositoryScope & {
  readonly builtinRole?: BuiltinWorkspaceSessionRoleId | undefined;
};
/** The session scope that the host gives a runtime. */
export type RuntimeSessionScope = (AgentSessionWorkflowScope | RuntimeSessionRepositoryScope) & {
  readonly subagent?: SubagentActivation | undefined;
};

/** Task and workspace records supply this root; do not store it separately. */
export type AgentSessionAuthorizedRoot = AgentSessionLiveRef & {
  sessionScope: RuntimeSessionScope;
  sideChat?:
    | { id: string; parent: import("./agent-chat-handoff-schemas").AgentChatRef }
    | undefined;
};

export const agentSessionUnboundAssociationSchema = z
  .object({
    kind: z.literal("unbound"),
  })
  .strict();
export type AgentSessionUnboundAssociation = z.infer<typeof agentSessionUnboundAssociationSchema>;

export const agentSessionAssociationSchema = z.discriminatedUnion("kind", [
  agentSessionWorkflowScopeSchema,
  agentSessionRepositoryScopeSchema,
  agentSessionUnboundAssociationSchema,
]);
export type AgentSessionAssociation = z.infer<typeof agentSessionAssociationSchema>;
/** The association of a runtime session. It never crosses the host boundary. */
export type RuntimeSessionAssociation = RuntimeSessionScope | AgentSessionUnboundAssociation;

export const agentModelSelectionSchema = z
  .object({
    runtimeKind: runtimeKindSchema.optional(),
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    providerId: z.string(),
    modelId: z.string(),
    variant: z.string().optional(),
    profileId: z.string().optional(),
    speed: z.string().min(1).optional(),
  })
  .strict();

export type AgentTranscriptModelSelection = z.infer<typeof agentModelSelectionSchema>;
