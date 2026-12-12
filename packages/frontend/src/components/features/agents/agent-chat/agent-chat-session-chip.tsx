import { WorkspaceDialogsContext } from "@/components/layout/workspace-dialogs-context";
import { useQueryClient } from "@tanstack/react-query";
import { workspaceListQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useOpenSideChatTab } from "@/features/session-panels/use-open-side-chat-tab";
import type { SessionDirectoryEntry, SessionKey } from "@openducktor/contracts";
import {
  type SessionDirectoryLookup,
  useSessionDirectoryEntry,
} from "@openducktor/frontend-core/queries/session-directory";
import {
  type SessionOpenFailure,
  useOpenSessionEntryTarget,
} from "@openducktor/frontend-core/sessions/session-chip";
import { sessionChipOfLookup } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import { useTranscriptSessions } from "@openducktor/frontend-core/sessions/transcript/transcript-session-references";
import { sessionNavigationTargetOfEntry } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import { type ReactElement, use, useCallback } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { buildSessionNavigationHref } from "@/features/session-navigation/sessions-route";
import { cn } from "@/lib/utils";
import {
  AGENT_CHAT_SESSION_CHIP_BUTTON_CLASS_NAME,
  AGENT_CHAT_SESSION_CHIP_CLASS_NAME,
  AGENT_CHAT_SESSION_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_SESSION_CHIP_LABEL_CLASS_NAME,
  AGENT_CHAT_SESSION_CHIP_UNAVAILABLE_CLASS_NAME,
} from "./agent-chat-session-chip-markup";
import { SessionIcon } from "./agent-chat-session-icon";
import { sessionCardAttributes } from "./session-card-attributes";

/** Opens the active session of a directory entry. */
export const useOpenSessionEntry = (): ((entry: SessionDirectoryEntry) => void) => {
  const navigate = useNavigate();
  const dialogs = use(WorkspaceDialogsContext);
  const client = useQueryClient();
  const openTab = useOpenSideChatTab();
  const open = useCallback(
    (root: SessionDirectoryEntry, sideChatId?: string) => {
      if (root.archived && sideChatId) {
        const workspace = client
          .getQueryData(workspaceListQueryOptions().queryKey)
          ?.find((item) => item.workspaceId === root.address.workspaceId);
        if (!workspace || !dialogs) {
          toast.error("Open the workspace to read this archived side chat.");
          return;
        }
        dialogs.openWorkspaceDialog(
          { kind: "archived_chats", workspace, sideChatId },
          document.activeElement instanceof HTMLElement ? document.activeElement : null,
        );
        return;
      }
      if (sideChatId) openTab(root.address, sideChatId);
      void navigate(buildSessionNavigationHref(sessionNavigationTargetOfEntry(root)));
    },
    [client, dialogs, navigate, openTab],
  );
  return useOpenSessionEntryTarget(open, useReportSessionOpenFailure());
};

/** Shows why a session did not open, in a toast. */
export const useReportSessionOpenFailure = (): ((failure: SessionOpenFailure) => void) =>
  useCallback((failure: SessionOpenFailure) => {
    const show = failure.tone === "warning" ? toast.warning : toast.error;
    show(failure.title, { description: failure.description });
  }, []);

type SessionChipProps = {
  address: SessionKey;
  /** The title that the message holds. It shows while the current title loads. */
  title: string | null;
  className?: string;
};

/**
 * A session in a transcript, a queue card, or a reply: the session icon and the current title. A
 * click opens the session, and a pointer that rests on it opens the card of the session. A session
 * that is not available shows a muted chip that opens nothing. A chip of a transcript reads the
 * session that the transcript already read; another chip reads its session itself.
 */
export function AgentChatSessionChip(props: SessionChipProps): ReactElement {
  const lookup = useTranscriptSessions()?.lookupOf(props.address) ?? null;
  return lookup ? (
    <SessionChipView {...props} lookup={lookup} />
  ) : (
    <QueriedSessionChip {...props} />
  );
}

function QueriedSessionChip(props: SessionChipProps): ReactElement {
  return <SessionChipView {...props} lookup={useSessionDirectoryEntry(props.address)} />;
}

function SessionChipView({
  address,
  title,
  className,
  lookup,
}: SessionChipProps & { lookup: SessionDirectoryLookup }): ReactElement {
  const chip = sessionChipOfLookup(lookup, title);
  const openEntry = useOpenSessionEntry();
  const { entry } = chip;
  if (entry !== null) {
    return (
      <span
        data-testid="session-chip"
        className={cn(AGENT_CHAT_SESSION_CHIP_CLASS_NAME, "mx-0.5 align-middle", className)}
      >
        <button
          type="button"
          className={AGENT_CHAT_SESSION_CHIP_BUTTON_CLASS_NAME}
          aria-label={`Open session: ${chip.label}`}
          onClick={() => openEntry(entry)}
          {...sessionCardAttributes(entry.address)}
        >
          <SessionIcon
            address={entry.address}
            entry={entry}
            className={AGENT_CHAT_SESSION_CHIP_ICON_CLASS_NAME}
          />
          <span className={AGENT_CHAT_SESSION_CHIP_LABEL_CLASS_NAME}>{chip.label}</span>
        </button>
      </span>
    );
  }
  return (
    <span
      data-testid="session-chip"
      className={cn(
        chip.status === "loading"
          ? AGENT_CHAT_SESSION_CHIP_CLASS_NAME
          : AGENT_CHAT_SESSION_CHIP_UNAVAILABLE_CLASS_NAME,
        "mx-0.5 align-middle",
        className,
      )}
      title={chip.error ?? undefined}
    >
      <SessionIcon address={address} className={AGENT_CHAT_SESSION_CHIP_ICON_CLASS_NAME} />
      <span className={AGENT_CHAT_SESSION_CHIP_LABEL_CLASS_NAME}>{chip.label}</span>
    </span>
  );
}
