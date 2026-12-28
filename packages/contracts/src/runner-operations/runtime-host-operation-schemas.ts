import { z } from "zod";
import { handoffContextPrefixSchema } from "../agent-chat-handoff-schemas";
import { agentSessionLiveRefSchema } from "../agent-session-schemas";
import { agentTextGenerationInputSchema } from "../agent-text-generation-schemas";
import {
  runtimeLifecycleImpactSchema,
  runtimeSettingsApplicationSchema,
} from "../host-runtime-schemas";
import { runtimeProfileIdSchema, runtimeProfileSettingsSchema } from "../runtime-profile-schemas";
import { voidOperationResultSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";

// The shared runtimes of a runner: the runtime part of a settings save, and the
// text generations of their models. The runner owns the runtimes. The server reaches them only
// through these operations.

/**
 * The profile change of a settings save. The runner plans the runtime changes of it, so both ends
 * plan the same change.
 */
export const runtimeProfileChangeSchema = z.strictObject({
  currentProfiles: z.array(runtimeProfileSettingsSchema),
  nextProfiles: z.array(runtimeProfileSettingsSchema),
  secretChangedProfileIds: z.array(runtimeProfileIdSchema),
});
export type RuntimeProfileChange = z.infer<typeof runtimeProfileChangeSchema>;

/** The answers of the JSON generations of the server. A Zod schema cannot cross the link. */
export const agentJsonAnswerNameSchema = z.enum([
  "naming.title",
  "naming.branch",
  "naming.branch_and_title",
]);
export type AgentJsonAnswerName = z.infer<typeof agentJsonAnswerNameSchema>;

const settingsChangeIdSchema = z.strictObject({ changeId: z.string().min(1) });

/** A text generation in the runner-local checkout folder `repoPath` of the workspace. */
const textGenerationInputSchema = z.strictObject({
  input: agentTextGenerationInputSchema,
  repoPath: z.string().min(1),
});

export const RUNTIME_HOST_OPERATIONS = {
  "runtimeHost.previewSettingsChange": {
    input: z.strictObject({ change: runtimeProfileChangeSchema }),
    result: runtimeLifecycleImpactSchema.nullable(),
    access: "read",
  },
  /**
   * Reserves the profiles of a change while the call runs, and sends `reserved` with the ID of the
   * change. No new work joins the profiles until a cancel of the call or a closed link ends the
   * change, so the server can write the settings between the check and the apply.
   */
  "runtimeHost.holdSettingsChange": {
    input: z.strictObject({ change: runtimeProfileChangeSchema }),
    result: voidOperationResultSchema,
    event: z.strictObject({ type: z.literal("reserved"), changeId: z.string().min(1) }),
    cancellable: true,
  },
  /** Checks the reserved change against the reviewed impact, inside the config write lock. */
  "runtimeHost.checkSettingsChange": {
    input: z.strictObject({ changeId: z.string().min(1), confirmation: z.string().nullable() }),
    result: z.discriminatedUnion("type", [
      z.strictObject({ type: z.literal("accepted") }),
      z.strictObject({ type: z.literal("impact_changed"), impact: runtimeLifecycleImpactSchema }),
    ]),
    access: "read",
  },
  /** Applies an accepted change after the settings write, while the reservation still holds. */
  "runtimeHost.applySettingsChange": {
    input: settingsChangeIdSchema,
    result: z.array(runtimeSettingsApplicationSchema),
  },
  /** The server parses the answer again with the schema of `answer`. */
  "textGeneration.generateJson": {
    input: textGenerationInputSchema.extend({ answer: agentJsonAnswerNameSchema }),
    result: z.strictObject({ answer: z.json() }),
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

export const RUNTIME_HOST_SERVER_REQUESTS = {
  /** The saved handoff receipt of a user message that starts with the handoff intro, or null. */
  "handoff.receiptRead": {
    input: z.strictObject({
      sessionRef: agentSessionLiveRefSchema,
      messageId: z.string().min(1),
      message: z.string(),
    }),
    result: handoffContextPrefixSchema.nullable(),
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
