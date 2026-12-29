import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  type SessionMentionScope,
  type SessionMentionSource,
  useSessionMentionSource,
} from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { useOpenSessionAddress } from "@openducktor/frontend-core/sessions/session-chip";
import { MessagesSquare } from "lucide-react";
import { roleIconForHint } from "@/lib/agent-role-presentation";
import { useOpenSessionEntry } from "./agent-chat-session-chip";
import { reportSessionOpenFailure } from "./report-session-open-failure";
import { type SessionIconOf, useSessionIconOf } from "./session-icon-of";

/** What the editor of a composer with session mentions can do. */
export type ComposerSessionMentionSource = SessionMentionSource & {
  /** Opens the session of a chip. A session that no longer exists shows why it does not open. */
  openSegment: (segmentId: string) => void;
  /** The icon of the session of a chip. */
  iconOf: SessionIconOf;
};

/** An editor without either mention source can render without a query client. */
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
  const openAddress = useOpenSessionAddress(useOpenSessionEntry(), reportSessionOpenFailure);
  const iconOf = useSessionIconOf();
  return {
    ...source,
    openSegment: (segmentId) => {
      const segment = draft.segments.find(({ id }) => id === segmentId);
      if (scope.directory && segment?.kind === "session_mention") openAddress(segment.session);
    },
    iconOf,
  };
}
