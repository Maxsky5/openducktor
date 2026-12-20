import type { AgentSessionLiveEnvelope } from "@openducktor/contracts";

/** The workspace of a live change, or null when the change names none. */
export const liveEnvelopeWorkspaceId = (envelope: AgentSessionLiveEnvelope): string | null => {
  if (envelope.type === "session_upsert") return envelope.session.ref.workspaceId;
  if (envelope.type === "session_removed") return envelope.ref.workspaceId;
  if (envelope.type === "transcript_event") return envelope.event.sessionRef.workspaceId;
  return "workspaceId" in envelope ? envelope.workspaceId : null;
};
