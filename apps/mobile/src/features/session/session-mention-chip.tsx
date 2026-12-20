import { useSessionChipRuntime } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import {
  formatSessionId,
  type SessionDirectoryEntry,
  type SessionKey,
} from "@openducktor/contracts";
import {
  type SessionDirectoryLookup,
  useSessionDirectoryEntry,
} from "@openducktor/frontend-core/queries/session-directory";
import {
  type SessionOpenFailure,
  useOpenSessionAddress,
  useOpenSessionEntryTarget,
} from "@openducktor/frontend-core/sessions/session-chip";
import { sessionChipOfLookup } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import { useTranscriptSessions } from "@openducktor/frontend-core/sessions/transcript/transcript-session-references";
import { sessionRoleOf } from "@openducktor/frontend-core/sessions/session-role-icon";
import { useNavigation, useRouter } from "expo-router";
import { memo, type ReactElement, use, useCallback } from "react";
import { useFeedbackStore } from "@/app-shell/app-services";
import { closeScreen } from "@/navigation/close-screen";
import { routes, sessionDirectoryEntryRoute } from "@/navigation/routes";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { Touchable } from "@/ui/touchable";
import { ReferenceChip } from "./reference-chip";
import { ChildNavigationContext } from "./child-navigation";

/** The route names of the session screen and of the tool details above it. */
const SESSION_SCREEN = "session";
const TOOL_CALL_SCREEN = "tool-call";

/**
 * Opens the active session of an address or a session key, as a session chip or a session link
 * does. A session that no longer exists shows why it does not open.
 *
 * The stack keeps one session screen, so Back from a session goes to the screen that opened the
 * first one, such as the Sessions list or a task. From a session, the new session replaces it.
 * From the tool details above a session, the details close and the new session replaces the
 * session below them. From any other screen, the session opens above it.
 */
export const useOpenSession = (): ((session: SessionKey) => void) => {
  const router = useRouter();
  const navigation = useNavigation();
  const openLinkedChild = use(ChildNavigationContext)?.openLinkedChild;
  const { feedback } = useFeedbackStore();
  const open = useCallback(
    (parent: SessionDirectoryEntry, sideChatId?: string) => {
      const state = navigation.getState();
      const screen = state?.routes[state.index]?.name;
      if (screen === SESSION_SCREEN && sideChatId && openLinkedChild?.(parent, sideChatId)) return;
      const route = sessionDirectoryEntryRoute(parent, sideChatId);
      if (screen === TOOL_CALL_SCREEN) closeScreen(navigation);
      if (screen === SESSION_SCREEN || screen === TOOL_CALL_SCREEN) router.replace(route);
      else router.push(route);
    },
    [navigation, router, openLinkedChild],
  );
  const report = useCallback(
    (failure: SessionOpenFailure) =>
      feedback.show(failure.tone, failure.title, { description: failure.description }),
    [feedback],
  );
  const openAddress = useOpenSessionAddress(useOpenSessionEntryTarget(open, report), report);
  return useCallback(
    (session: SessionKey) => {
      blurFocusedField();
      openAddress(session);
    },
    [openAddress],
  );
};

type SessionMentionChipProps = {
  session: SessionKey;
  title: string | null;
  size?: "default" | "compact";
};

/**
 * A session chip: the session icon and the current name of the session. A press opens the
 * session, and a long press opens its card, as a desktop hover does. A session that no longer
 * exists, or whose workspace is not open, shows "Session not available" and opens nothing.
 * `title` shows while the name loads. A chip of a transcript reads the session that the transcript
 * already read; another chip reads its session itself.
 */
export const SessionMentionChip = memo(function SessionMentionChip(
  props: SessionMentionChipProps,
): ReactElement {
  const lookup = useTranscriptSessions()?.lookupOf(props.session) ?? null;
  return lookup ? (
    <SessionMentionChipView {...props} lookup={lookup} />
  ) : (
    <QueriedSessionMentionChip {...props} />
  );
});

function QueriedSessionMentionChip(props: SessionMentionChipProps): ReactElement {
  return <SessionMentionChipView {...props} lookup={useSessionDirectoryEntry(props.session)} />;
}

function SessionMentionChipView({
  session,
  title,
  size = "default",
  lookup,
}: SessionMentionChipProps & { lookup: SessionDirectoryLookup }): ReactElement {
  const chip = sessionChipOfLookup(lookup, title);
  const openSession = useOpenSession();
  const open = useCallback(() => openSession(session), [openSession, session]);
  const router = useRouter();
  const showCard = useCallback(() => {
    blurFocusedField();
    router.push(routes.sessionCard(session.workspaceId, formatSessionId(session)));
  }, [router, session]);
  const kind = session.kind === "task" ? "session_task" : "session_chat";
  const runtime = useSessionChipRuntime(chip.entry);
  const role = sessionRoleOf(chip.entry?.address ?? session);
  if (chip.status === "unavailable") {
    return (
      <ReferenceChip kind={kind} label={chip.label} size={size} sessionRole={role} unavailable />
    );
  }
  return (
    <Touchable
      feedback="opacity"
      accessibilityRole="link"
      accessibilityLabel={
        runtime ? `Open session ${chip.label}, ${runtime.label}` : `Open session ${chip.label}`
      }
      accessibilityHint="Long press for the session model, effort, and branch."
      onPress={open}
      onLongPress={showCard}
    >
      <ReferenceChip
        kind={kind}
        label={chip.label}
        size={size}
        sessionRole={role}
        runtime={runtime}
      />
    </Touchable>
  );
}
