import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  type SessionMentionScope,
  type SessionMentionSource,
  useSessionMentionSource,
} from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { useOpenSessionAddress } from "@openducktor/frontend-core/sessions/session-chip";
import { MessagesSquare } from "lucide-react";
import { roleIconForHint } from "@/lib/agent-role-presentation";
import { useOpenSessionEntry, useReportSessionOpenFailure } from "./agent-chat-session-chip";
import { type SessionIconOf, useSessionIconOf } from "./agent-chat-session-icon";

/** What the editor of a composer with session mentions can do. */
export type ComposerSessionMentionSource = SessionMentionSource & {
  /** Opens the session of a chip. A session that no longer exists shows why it does not open. */
  openSegment: (segmentId: string) => void;
  /** The icon of the session of a chip. */
  iconOf: SessionIconOf;
};

/**
 * A composer without a session scope has no session mentions. The editor of such a composer reads
 * no query, so it also renders without a query client.
 */
export const NO_SESSION_MENTIONS: ComposerSessionMentionSource = {
  resolvePastedText: null,
  chipDisplays: {},
  openSegment: () => {},
  iconOf: (address) =>
    address.kind === "workspace"
      ? { Icon: MessagesSquare, key: "chat" }
      : { Icon: roleIconForHint(undefined), key: "role:agent" },
};

/**
 * Gives the editor its paste conversion, chip opener, and the current title of each session chip,
 * so the editor draws chips with the names that the directory has now.
 */
export function useComposerSessionMentions({
  scope,
  draft,
}: {
  scope: SessionMentionScope;
  draft: AgentChatComposerDraft;
}): ComposerSessionMentionSource {
  const source = useSessionMentionSource(scope, draft);
  const openAddress = useOpenSessionAddress(useOpenSessionEntry(), useReportSessionOpenFailure());
  const iconOf = useSessionIconOf();
  return {
    ...source,
    openSegment: (segmentId) => {
      const segment = draft.segments.find(({ id }) => id === segmentId);
      if (segment?.kind === "session_mention") openAddress(segment.session);
    },
    iconOf,
  };
}
