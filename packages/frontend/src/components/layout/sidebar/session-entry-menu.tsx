import { formatSessionLink } from "@openducktor/contracts";
import {
  entryOwner,
  transferLabel,
  useTransferProgress,
  phaseLabel,
} from "@openducktor/frontend-core/queries/runner-transfer";
import {
  ArrowRightLeft,
  Archive,
  Copy,
  Folder,
  Link,
  Mail,
  MailOpen,
  Pencil,
  Trash2,
} from "lucide-react";
import { memo, useRef, type ReactElement } from "react";
import { useCommandPaletteCommands } from "@/features/command-palette/command-palette-registry-context";
import { paletteChatKey } from "@/features/command-palette/command-palette-row-keys";
import { ShortcutMenuItem } from "@/features/shortcuts/shortcut-controls";
import {
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import {
  useSessionUnread,
  useSetSessionUnread,
} from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import { sessionEntryLocation } from "@openducktor/frontend-core/sessions/navigation/session-entry-presentation";
import { sessionAddressOfNavigationTarget } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import type { SessionNavigationEntry } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { SESSION_MENU_LABELS } from "@openducktor/frontend-core/workspace-sessions/workspace-session-menu";
import { useSetSessionRowAside } from "./session-entry-preview";
import { useSessionMenu } from "./session-menu-provider";
import { SessionSnoozeMenuItem } from "./session-snooze-menu";

export const SessionEntryMenu = memo(function SessionEntryMenu({
  entry,
  onCloseAutoFocus,
}: {
  entry: SessionNavigationEntry;
  onCloseAutoFocus: (event: Event) => void;
}): ReactElement {
  const openingDialog = useRef(false);
  return (
    <ContextMenuContent
      className="w-56"
      onCloseAutoFocus={(event) => {
        if (openingDialog.current) event.preventDefault();
        else onCloseAutoFocus(event);
        openingDialog.current = false;
      }}
    >
      <SessionMenuItems
        entry={entry}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenDialog={() => {
          openingDialog.current = true;
        }}
      />
    </ContextMenuContent>
  );
});

function SessionMenuItems({
  entry,
  onCloseAutoFocus,
  onOpenDialog,
}: {
  entry: SessionNavigationEntry;
  onCloseAutoFocus: (event: Event) => void;
  onOpenDialog: () => void;
}): ReactElement {
  const owner = entryOwner(entry);
  const { move, progress } = useTransferProgress(owner);
  const unread = useSessionUnread(entry);
  const setUnread = useSetSessionUnread();
  const { requestDialog, requestSnoozeCustom } = useSessionMenu();
  const setAside = useSetSessionRowAside();
  const pageCommands = useCommandPaletteCommands();
  if (entry.context.kind === "workspace_draft") {
    return (
      <DraftMenuItems entry={entry} draft={entry.context} onCloseAutoFocus={onCloseAutoFocus} />
    );
  }
  const workspaceSession = entry.context.kind === "workspace" ? entry.context.session : null;
  const shortcutAvailable = Boolean(
    workspaceSession &&
    pageCommands.some(
      (command) =>
        !command.paletteOnly &&
        command.target?.kind === "chat" &&
        command.target.key === paletteChatKey(entry.workspace.workspaceId, workspaceSession.id),
    ),
  );
  const ReadIcon = unread ? MailOpen : Mail;
  const openDialog = (action: "rename" | "archive") => {
    if (!workspaceSession) return;
    onOpenDialog();
    // The row leaves before the dialog returns the focus.
    if (action === "archive") setAside(entry.key);
    requestDialog({
      action,
      workspace: entry.workspace,
      record: workspaceSession,
      onCloseAutoFocus,
    });
  };
  return (
    <>
      <ContextMenuGroup>
        <ShortcutMenuItem
          shortcutId={shortcutAvailable ? (unread ? "chat-read" : "chat-unread") : undefined}
          className="cursor-pointer"
          onSelect={() => setUnread(entry, !unread)}
        >
          <ReadIcon aria-hidden="true" />
          {unread ? SESSION_MENU_LABELS.markRead : SESSION_MENU_LABELS.markUnread}
        </ShortcutMenuItem>
        {workspaceSession && (
          <ShortcutMenuItem
            shortcutId={shortcutAvailable ? "chat-rename" : undefined}
            className="cursor-pointer"
            onSelect={() => openDialog("rename")}
          >
            <Pencil aria-hidden="true" />
            {SESSION_MENU_LABELS.rename}
          </ShortcutMenuItem>
        )}
        {move && owner && (
          <ShortcutMenuItem
            shortcutId={undefined}
            onSelect={() => {
              onOpenDialog();
              move(owner);
            }}
          >
            <ArrowRightLeft aria-hidden="true" />
            {progress ? phaseLabel(progress) : transferLabel}
          </ShortcutMenuItem>
        )}
        <SessionSnoozeMenuItem
          entry={entry}
          onSnoozeCustom={(chat) => {
            onOpenDialog();
            requestSnoozeCustom({ chat, title: entry.title, onCloseAutoFocus });
          }}
        />
      </ContextMenuGroup>
      <ContextMenuSeparator />
      <SessionCopyMenuItems entry={entry} shortcutAvailable={shortcutAvailable} />
      {workspaceSession && (
        <>
          <ContextMenuSeparator />
          <ContextMenuGroup>
            <ShortcutMenuItem
              shortcutId={shortcutAvailable ? "chat-archive" : undefined}
              className="cursor-pointer"
              onSelect={() => openDialog("archive")}
            >
              <Archive aria-hidden="true" />
              {SESSION_MENU_LABELS.archive}
            </ShortcutMenuItem>
          </ContextMenuGroup>
        </>
      )}
    </>
  );
}

type WorkspaceDraftContext = Extract<
  SessionNavigationEntry["context"],
  { kind: "workspace_draft" }
>;

/** The menu of a chat draft: only Discard draft. */
function DraftMenuItems({
  entry,
  draft,
  onCloseAutoFocus,
}: {
  entry: SessionNavigationEntry;
  draft: WorkspaceDraftContext;
  onCloseAutoFocus: (event: Event) => void;
}): ReactElement {
  const { requestDiscardDraft } = useSessionMenu();
  return (
    <ContextMenuGroup>
      <ShortcutMenuItem
        shortcutId={undefined}
        className="cursor-pointer text-destructive focus:text-destructive"
        disabled={draft.isStarting}
        onSelect={() => {
          // The question can open later than this menu closes, so the row takes the focus first.
          requestDiscardDraft({
            workspaceId: entry.workspace.workspaceId,
            draftId: draft.draftId,
            onCloseAutoFocus,
          });
        }}
      >
        <Trash2 aria-hidden="true" />
        Discard draft
      </ShortcutMenuItem>
    </ContextMenuGroup>
  );
}

/** Copy the working directory, the external session ID, and the session link. */
function SessionCopyMenuItems({
  entry,
  shortcutAvailable,
}: {
  entry: SessionNavigationEntry;
  shortcutAvailable: boolean;
}): ReactElement {
  const { copyToClipboard, copySessionLink } = useSessionMenu();
  const { externalSessionId, workingDirectory } = sessionEntryLocation(entry);
  const address = sessionAddressOfNavigationTarget(entry.target);
  return (
    <ContextMenuGroup>
      <ShortcutMenuItem
        shortcutId={shortcutAvailable ? "chat-copy-path" : undefined}
        className="cursor-pointer"
        disabled={!workingDirectory}
        onSelect={() => {
          if (workingDirectory) void copyToClipboard(workingDirectory);
        }}
      >
        <Folder aria-hidden="true" />
        {SESSION_MENU_LABELS.copyWorkingDirectory}
      </ShortcutMenuItem>
      <ShortcutMenuItem
        shortcutId={shortcutAvailable ? "chat-copy-id" : undefined}
        className="cursor-pointer"
        disabled={!externalSessionId}
        onSelect={() => {
          if (externalSessionId) void copyToClipboard(externalSessionId);
        }}
      >
        <Copy aria-hidden="true" />
        {SESSION_MENU_LABELS.copyExternalSessionId}
      </ShortcutMenuItem>
      <ShortcutMenuItem
        shortcutId={shortcutAvailable ? "chat-copy-link" : undefined}
        className="cursor-pointer"
        disabled={!address}
        onSelect={() => {
          if (address) void copySessionLink(formatSessionLink(address));
        }}
      >
        <Link aria-hidden="true" />
        {SESSION_MENU_LABELS.copySessionLink}
      </ShortcutMenuItem>
    </ContextMenuGroup>
  );
}
