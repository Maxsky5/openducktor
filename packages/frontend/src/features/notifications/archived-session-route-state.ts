import { workspaceRecordSchema } from "@openducktor/contracts";
import { z } from "zod";

/** The router state of a **Session archived** notification: Archived sessions on one session. */
export const archivedSessionRouteStateSchema = z.object({
  archivedSession: z.object({
    workspace: workspaceRecordSchema.pick({
      workspaceId: true,
      workspaceName: true,
      checkout: true,
    }),
    sessionId: z.string().min(1),
  }),
});
export type ArchivedSessionRouteState = z.infer<typeof archivedSessionRouteStateSchema>;
