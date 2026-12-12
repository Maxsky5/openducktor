import { parseSessionId, type SessionKey } from "@openducktor/contracts";
import { z } from "zod";
import type { RawRouteParams } from "@/navigation/route-params";

const sessionCardParamsSchema = z.object({
  workspaceId: z.string().min(1),
  sessionId: z.string().min(1),
});

/** The session of a session card sheet, or null for a malformed address. */
export const parseSessionCardParams = (params: RawRouteParams): SessionKey | null => {
  const parsed = sessionCardParamsSchema.safeParse(params);
  if (!parsed.success) return null;
  const session = parseSessionId(parsed.data.sessionId);
  return session ? { ...session, workspaceId: parsed.data.workspaceId } : null;
};
