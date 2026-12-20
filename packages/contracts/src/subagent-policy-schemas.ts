import { z } from "zod";
import { agentToolNameSchema } from "./agent-workflow-schemas";
import { agentSessionLiveRefSchema } from "./agent-session-schemas";
import { claudePolicyFieldsSchema } from "./claude-policy-schemas";
import { ANTIGRAVITY_MODE_VALUES, codexEffectivePolicySchema } from "./config-schemas";
import { openCodePermissionRuleSchema } from "./opencode-permission-schemas";

export const workflowRolePolicySchema = z.strictObject({
  tools: z.array(agentToolNameSchema),
  readOnly: z.boolean(),
});

/** The selected runtime's settings. Older bindings can also contain ancestor snapshots. */
export const subagentNativePolicySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("codex"),
    policy: codexEffectivePolicySchema.omit({ adjustmentReason: true }),
  }),
  z.strictObject({ kind: z.literal("claude"), policy: claudePolicyFieldsSchema }),
  z.strictObject({ kind: z.literal("opencode"), policy: z.array(openCodePermissionRuleSchema) }),
  z.strictObject({
    kind: z.literal("antigravity"),
    policy: z.strictObject({ mode: z.enum(ANTIGRAVITY_MODE_VALUES) }),
  }),
]);
export type SubagentNativePolicy = z.infer<typeof subagentNativePolicySchema>;

/** Only the server and runner exchange a binding. A client cannot supply one. */
export const subagentBindingSchema = z.strictObject({
  rolePolicy: workflowRolePolicySchema,
  native: z.array(subagentNativePolicySchema).min(1),
  mcpTools: z.array(agentToolNameSchema),
});
export type SubagentBinding = z.infer<typeof subagentBindingSchema>;
const subagentId = z.string().trim().min(1);
export const subagentActivationSchema = z.strictObject({
  subagentId,
  binding: subagentBindingSchema,
});
export type SubagentActivation = z.infer<typeof subagentActivationSchema>;
export const subagentLaunchSchema = z.union([
  z.strictObject({ subagentId, parent: agentSessionLiveRefSchema }),
  subagentActivationSchema.extend({ source: agentSessionLiveRefSchema.optional() }),
]);
export type SubagentLaunch = z.infer<typeof subagentLaunchSchema>;
