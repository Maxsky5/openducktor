import { z } from "zod";
export const attachedToTargetSchema = z.object({
  sessionId: z.string(),
  targetInfo: z.object({
    targetId: z.string(),
    type: z.string(),
    url: z.string(),
    openerId: z.string().optional(),
    canAccessOpener: z.boolean().optional(),
  }),
  waitingForDebugger: z.boolean(),
});
export const createTargetResultSchema = z.object({ targetId: z.string() });
