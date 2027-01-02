import type { RunnerChoice } from "@openducktor/frontend-core/queries/runners";
import { TransferButton } from "@/components/features/runners/runner-transfer-dialog";
import { CommandPaletteRegistryContext } from "@/features/command-palette/command-palette-registry-context";
import {
  useOnSessionViewHide,
  useSessionViewActive,
  useSessionViewShownReader,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { useCommandPalettePageCommands } from "@/features/command-palette/command-palette-context";
import {
  useSessionUnreadKey,
  useSetSessionUnreadKey,
} from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import { workspaceSessionReadKey } from "@openducktor/frontend-core/sessions/navigation/session-read-keys";
import { formatSessionLink, type WorkspaceSession } from "@openducktor/contracts";
import { SESSION_LINK_COPIED_MESSAGE } from "@openducktor/frontend-core/workspace-sessions/workspace-session-menu";
import { Archive, Pencil } from "lucide-react";
import { memo, type ReactElement, type ReactNode, use, useRef, useState } from "react";
import {
  SessionActionButton,
  SessionActionMenuTrigger,
} from "@/components/features/agents/session-action-button";
import { SessionOpenInAction } from "@/components/features/agents/session-open-in-action";
import { SessionPageHeader } from "@/components/features/agents/session-page-header";
import { PullRequestLink } from "@/components/features/pull-request-link";
import { Button } from "@/components/ui/button";
import { useDialogPresence } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { copyWithToast } from "@/lib/use-copy-to-clipboard";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import type { ActiveWorkspace } from "@/types/state-slices";
import { WorkspaceSessionRenameDialog } from "./workspace-session-rename-dialog";

export type HeaderChromeReveal = "default" | "deferred" | "smooth";

type Props = {
  owner?: RunnerChoice;
  workspace: ActiveWorkspace;
  record: WorkspaceSession;
  repoActions: ReactNode;
  mcpControl?: ReactNode;
  viewControls: ReactNode;
  onArchive: (onCloseAutoFocus: (event: Event) => void) => void;
  isArchiving: boolean;
  chromeReveal?: HeaderChromeReveal;
  startupTitleFallback?: string | null;
};

function HeaderTitle({ title }: { title: string }): ReactElement {
  const [truncated, setTruncated] = useState(false);
  const [open, setOpen] = useState(false);
  const updateTruncation = (element: HTMLHeadingElement) => {
    setTruncated(element.scrollWidth > element.clientWidth);
  };
  return (
    <Tooltip open={truncated && open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <h2
          className="min-w-0 truncate text-sm font-semibold leading-5"
          onPointerEnter={(event) => updateTruncation(event.currentTarget)}
          onFocus={(event) => updateTruncation(event.currentTarget)}
        >
          {title}
        </h2>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="max-w-96">
        {title}
      </TooltipContent>
    </Tooltip>
  );
}

/** What Open In opens for each folder of a session. */
const OPEN_IN_LABELS = {
  local_repo_root: "repository root",
  local_worktree: "workspace worktree",
  session_folder: "session folder",
} satisfies Record<WorkspaceSession["executionTarget"]["kind"], string>;

const chromeRevealClass = (chromeReveal: HeaderChromeReveal): string => {
  if (chromeReveal === "deferred") return "session-header-deferred flex items-center gap-1.5";
  if (chromeReveal === "smooth") return "session-header-reveal flex items-center gap-1.5";
  return "contents";
};

export const WorkspaceSessionHeader = memo(function WorkspaceSessionHeader({
  workspace,
  record,
  repoActions,
  mcpControl = null,
  viewControls,
  onArchive,
  owner,
  isArchiving,
  chromeReveal = "default",
  startupTitleFallback = null,
}: Props): ReactElement {
  const shortcutRegistry = use(CommandPaletteRegistryContext);
  const [menuOpen, setMenuOpen] = useState(false);
  const machineBlocked = !!owner && !owner.ready;
  const [renaming, setRenaming] = useState(false);
  useOnSessionViewHide(() => setRenaming(false));
  const renameMounted = useDialogPresence(renaming);
  const actionsButton = useRef<HTMLButtonElement>(null);
  const hasRecordTitle =
    Boolean(record.manualTitle?.trim()) || Boolean(record.generatedTitle?.trim());
  const title =
    !hasRecordTitle && startupTitleFallback?.trim()
      ? startupTitleFallback.trim()
      : workspaceSessionTitle(record);
  const { workingDirectory } = record.executionTarget;
  const contextMode = record.executionTarget.kind === "local_repo_root" ? "repository" : "worktree";
  const archive = (trigger: HTMLButtonElement | null): void => {
    setMenuOpen(false);
    onArchive((event) => {
      event.preventDefault();
      trigger?.focus();
    });
  };
  return (
    <>
      {shortcutRegistry && !machineBlocked ? (
        <WorkspaceSessionShortcuts
          workspace={workspace}
          record={record}
          isArchiving={isArchiving}
          workingDirectory={workingDirectory}
          onRename={() => {
            setMenuOpen(false);
            setRenaming(true);
          }}
          onArchive={() => archive(actionsButton.current)}
        />
      ) : null}
      <SessionPageHeader
        title={<HeaderTitle title={title} />}
        actions={
          <div className={chromeRevealClass(chromeReveal)}>
            {record.archivedAt === null && (
              <TransferButton
                owner={{
                  kind: "workspace_session",
                  sessionId: record.id,
                  workspaceId: workspace.workspaceId,
                }}
              />
            )}
            {record.pullRequest ? (
              <PullRequestLink pullRequest={record.pullRequest} className="shrink-0" />
            ) : null}
            {mcpControl}
            {repoActions}
            <div className="flex items-center">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">
                    <SessionActionButton
                      aria-label="Archive session"
                      disabled={isArchiving || machineBlocked}
                      onClick={(event) => archive(event.currentTarget)}
                    >
                      <Archive className="size-3.5" aria-hidden="true" />
                      <span className="truncate @max-[640px]/session-header:hidden">Archive</span>
                    </SessionActionButton>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom">Archive session</TooltipContent>
              </Tooltip>
              <Popover open={menuOpen} onOpenChange={setMenuOpen}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <PopoverTrigger asChild>
                      <SessionActionMenuTrigger
                        ref={actionsButton}
                        aria-label="Session actions"
                        disabled={isArchiving}
                      />
                    </PopoverTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">Session actions</TooltipContent>
                </Tooltip>
                <PopoverContent
                  align="end"
                  aria-label="Session actions"
                  className="w-40 p-1.5"
                  onCloseAutoFocus={(event) => {
                    if (renaming) event.preventDefault();
                  }}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="w-full justify-start"
                    disabled={isArchiving}
                    onClick={() => {
                      setMenuOpen(false);
                      setRenaming(true);
                    }}
                  >
                    <Pencil aria-hidden="true" />
                    Rename
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="w-full justify-start"
                    disabled={isArchiving || machineBlocked}
                    onClick={() => archive(actionsButton.current)}
                  >
                    <Archive aria-hidden="true" />
                    Archive session
                  </Button>
                </PopoverContent>
              </Popover>
            </div>
          </div>
        }
        openIn={
          <div className={chromeRevealClass(chromeReveal)}>
            {!machineBlocked && (
              <SessionOpenInAction
                runnerId={record.runnerId}
                contextMode={contextMode}
                targetPath={workingDirectory}
                targetLabel={OPEN_IN_LABELS[record.executionTarget.kind]}
                disabledReason={null}
              />
            )}
          </div>
        }
        // The draft already shows the panel buttons, so they stay while the session starts.
        viewControls={viewControls}
      />
      {renameMounted && (
        <WorkspaceSessionRenameDialog
          open={renaming}
          workspaceId={workspace.workspaceId}
          record={record}
          onClose={() => setRenaming(false)}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            actionsButton.current?.focus();
          }}
        />
      )}
    </>
  );
});

function WorkspaceSessionShortcuts({
  workspace,
  record,
  workingDirectory,
  isArchiving,
  onRename,
  onArchive,
}: {
  workspace: ActiveWorkspace;
  record: WorkspaceSession;
  workingDirectory: string;
  isArchiving: boolean;
  onRename(): void;
  onArchive(): void;
}): null {
  const active = useSessionViewActive();
  const isShown = useSessionViewShownReader();
  const readKey = workspaceSessionReadKey(workspace.workspaceId, record);
  const unread = useSessionUnreadKey(readKey);
  const setUnread = useSetSessionUnreadKey();
  useCommandPalettePageCommands(
    (active
      ? [
          { id: "chat-open" as const, label: "Open session", run: () => {} },
          {
            id: "chat-rename" as const,
            label: "Rename session",
            disabledReason: () => (isArchiving ? "The session is being archived." : null),
            run: onRename,
          },
          {
            id: "chat-archive" as const,
            label: "Archive session",
            disabledReason: () => (isArchiving ? "The session is being archived." : null),
            run: onArchive,
          },
          {
            id: unread ? ("chat-read" as const) : ("chat-unread" as const),
            label: unread ? "Mark as read" : "Mark as unread",
            run: () => setUnread(readKey, !unread),
          },
          {
            id: "chat-copy-id" as const,
            label: "Copy external session ID",
            disabledReason: () =>
              record.externalSessionId ? null : "No external session ID is available.",
            run: () => {
              if (record.externalSessionId) void copyWithToast(record.externalSessionId);
            },
          },
          {
            id: "chat-copy-link" as const,
            label: "Copy session link",
            run: () =>
              void copyWithToast(
                formatSessionLink({
                  workspaceId: workspace.workspaceId,
                  kind: "workspace",
                  workspaceSessionId: record.id,
                }),
                { successMessage: SESSION_LINK_COPIED_MESSAGE },
              ),
          },
          {
            id: "chat-copy-path" as const,
            label: "Copy working directory",
            disabledReason: () => null,
            run: () => void copyWithToast(workingDirectory),
          },
        ]
      : []
    ).map((command) => ({
      ...command,
      isVisible: isShown,
      icon: Pencil,
      target: { kind: "chat", key: record.id },
    })),
  );
  return null;
}
