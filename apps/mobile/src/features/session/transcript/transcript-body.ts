import type { AgentChatTranscriptNotice } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import type { TranscriptLoadView } from "@openducktor/frontend-core/sessions/transcript/use-transcript-load-phase";

/** What the transcript area shows. */
export type TranscriptBody<Session> =
  | { kind: "skeleton"; label: string }
  /** No session, with its notice, such as a failure. */
  | { kind: "notice"; notice: AgentChatTranscriptNotice }
  /** No session and no notice. */
  | { kind: "emptyNote" }
  /** A session without messages. */
  | { kind: "emptySession" }
  | { kind: "list"; session: Session };

const EMPTY_NOTE_BODY = Object.freeze({ kind: "emptyNote" as const });
const EMPTY_SESSION_BODY = Object.freeze({ kind: "emptySession" as const });

/** The body of the transcript: its wait first, then its session and rows. */
export const selectTranscriptBody = <Session>({
  view,
  session,
  notice,
  rowCount,
}: {
  view: TranscriptLoadView;
  session: Session | null;
  notice: AgentChatTranscriptNotice | null;
  rowCount: number;
}): TranscriptBody<Session> => {
  if (view.kind !== "content") return view;
  if (session === null) return notice ? { kind: "notice", notice } : EMPTY_NOTE_BODY;
  return rowCount === 0 ? EMPTY_SESSION_BODY : { kind: "list", session };
};
