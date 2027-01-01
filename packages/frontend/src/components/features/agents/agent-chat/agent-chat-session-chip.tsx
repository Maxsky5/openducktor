import { WorkspaceDialogsContext } from "@/components/layout/workspace-dialogs-context";
import { useQueryClient } from "@tanstack/react-query";
import { workspaceListQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useOpenSideChatTab } from "@/features/session-panels/use-open-side-chat-tab";
import type { SessionDirectoryEntry, SessionKey } from "@openducktor/contracts";
import {
  type SessionDirectoryLookup,
  useSessionDirectoryEntry,
} from "@openducktor/frontend-core/queries/session-directory";
import { useOpenSessionEntryTarget } from "@openducktor/frontend-core/sessions/session-chip";
import { sessionChipOfLookup } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import { useTranscriptSessions } from "@openducktor/frontend-core/sessions/transcript/transcript-session-references";
import { sessionNavigationTargetOfEntry } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import { type ReactElement, use, useCallback } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { buildSessionNavigationHref } from "@/features/session-navigation/sessions-route";
import { cn } from "@/lib/utils";
import { ChatChipContent } from "./agent-chat-chip";
import { chatChipClassName } from "./agent-chat-chip-tone";
import { SessionIcon } from "./agent-chat-session-icon";
import { reportSessionOpenFailure } from "./report-session-open-failure";
import { sessionCardAttributes } from "./session-card-attributes";

const SESSION_CHIP_LAYOUT_CLASS_NAME = "mx-0.5 max-w-72 align-middle";

/** A chip on a tool line or above a bubble: no side margin, the line height, and it shrinks to its room. */
export const SESSION_CHIP_COMPACT_CLASS_NAME = "mx-0 h-5 min-w-0 max-w-full";

/** Opens the active session of a directory entry. */
const useOpenSessionEntry = (): ((entry: SessionDirectoryEntry) => void) => {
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
  return useOpenSessionEntryTarget(open, reportSessionOpenFailure);
};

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
        className={chatChipClassName("session", cn(SESSION_CHIP_LAYOUT_CLASS_NAME, className))}
      >
        <button
          type="button"
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-full focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          aria-label={`Open session: ${chip.label}`}
          onClick={() => openEntry(entry)}
          {...sessionCardAttributes(entry.address)}
        >
          <ChatChipContent
            tone="session"
            icon={<SessionIcon address={entry.address} entry={entry} />}
            label={chip.label}
          />
        </button>
      </span>
    );
  }
  const tone = chip.status === "loading" ? "session" : "unavailable";
  return (
    <span
      data-testid="session-chip"
      className={chatChipClassName(tone, cn(SESSION_CHIP_LAYOUT_CLASS_NAME, className))}
      title={chip.error ?? undefined}
    >
      <ChatChipContent tone={tone} icon={<SessionIcon address={address} />} label={chip.label} />
    </span>
  );
}
