import type { ModelTarget, SessionAddress } from "@openducktor/contracts";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  SESSION_LINK_CHECK_FAILED_TITLE,
  sessionLinkCheckFailedDescription,
} from "@openducktor/frontend-core/drafts/session-link-paste";
import {
  type SessionMentionScope,
  type SessionMentionSource,
  useSessionMentionSource,
} from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { useCallback, useMemo } from "react";
import { useFeedbackStore } from "@/app-shell/app-services";
import { useOpenSession } from "@/features/session/session-mention-chip";
import { showModelDetails } from "@/features/session/model-mention-presentation";

/** Everything that a composer does with session mentions. */
export type SessionMentions = SessionMentionSource & {
  /** The session directory and model catalogs available for this composer. */
  scope: SessionMentionScope | null;
  /** Opens the session of a tapped chip. The draft stays saved. */
  openSession: ((session: SessionAddress) => void) | null;
  showModel: (target: ModelTarget, unavailable: boolean) => void;
  /** Shows why the session links of a paste stay text. */
  reportLinkCheckFailure: (cause: unknown) => void;
};

/** The session mentions of one composer: its scope, its link conversion, its chips. */
export function useSessionMentions(
  scope: SessionMentionScope | null,
  draft: AgentChatComposerDraft,
): SessionMentions {
  const { feedback } = useFeedbackStore();
  const { resolvePastedText, chipDisplays } = useSessionMentionSource(scope, draft);
  const openSession = useOpenSession();
  const reportLinkCheckFailure = useCallback(
    (cause: unknown) =>
      feedback.show("error", SESSION_LINK_CHECK_FAILED_TITLE, {
        description: sessionLinkCheckFailedDescription(cause),
      }),
    [feedback],
  );
  return useMemo(
    () => ({
      scope,
      resolvePastedText,
      chipDisplays,
      openSession: scope?.directory ? openSession : null,
      showModel: (target, unavailable) => showModelDetails(feedback, target, unavailable),
      reportLinkCheckFailure,
    }),
    [chipDisplays, feedback, openSession, reportLinkCheckFailure, resolvePastedText, scope],
  );
}
