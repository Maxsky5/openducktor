import { z } from "zod";
import { agentSessionResumeIntentSchema } from "../agent-session-control-schemas";
import { agentSessionControlSummarySchema } from "../agent-session-summary-schemas";
import { workspaceIdSchema } from "../workspace-id-schemas";
import { emptyOperationInputSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";

// The work that the live sessions of a runner do without a client: the workflow approval policy
// and the auto-resume after a usage limit. The runner runs both, and reads server data through the
// server requests.

export const SESSION_AUTOMATION_SERVER_REQUESTS = {
  /** Resumes a session that stopped on a usage limit, as the Resume button does. */
  "session.resume": {
    input: z.strictObject({ intent: z.object(agentSessionResumeIntentSchema.shape) }),
    result: agentSessionControlSummarySchema,
  },
  "settings.autoResumeRead": {
    input: emptyOperationInputSchema,
    result: z.strictObject({ enabled: z.boolean() }),
  },
  "workspace.openScopesRead": {
    input: emptyOperationInputSchema,
    result: z.strictObject({ workspaceIds: z.array(workspaceIdSchema) }),
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
