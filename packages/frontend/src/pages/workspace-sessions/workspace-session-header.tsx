import { CommandPaletteRegistryContext } from "@/features/command-palette/command-palette-registry-context";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { useCommandPalettePageCommands } from "@/features/command-palette/command-palette-context";
import {
  useSessionUnreadKey,
  useSetSessionUnreadKey,
} from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import { workspaceSessionReadKey } from "@openducktor/frontend-core/sessions/navigation/session-read-keys";
import type { WorkspaceSession } from "@openducktor/contracts";
import { Archive, Bot, Check, Folder, Pencil } from "lucide-react";
import { type ReactElement, type ReactNode, use, useRef, useState } from "react";
import {
  SessionActionButton,
  SessionActionMenuTrigger,
} from "@/components/features/agents/session-action-button";
import { SessionOpenInAction } from "@/components/features/agents/session-open-in-action";
import { SessionPageHeader } from "@/components/features/agents/session-page-header";
import { Button } from "@/components/ui/button";
import { useDialogPresence } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import {
  workspaceSessionTitle,
  workspaceSessionWorkingDirectory,
} from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { workspaceSessionRoleKindLabel } from "@openducktor/frontend-core/workspace-sessions/workspace-session-role-label";
import type { ActiveWorkspace } from "@/types/state-slices";
import { WorkspaceSessionRenameDialog } from "./workspace-session-rename-dialog";

export type HeaderChromeReveal = "default" | "deferred" | "smooth";

type Props = {
  workspace: ActiveWorkspace;
  record: WorkspaceSession;
  repoActions: ReactNode;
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

const chromeRevealClass = (chromeReveal: HeaderChromeReveal): string => {
  if (chromeReveal === "deferred") return "session-header-deferred flex items-center gap-1.5";
  if (chromeReveal === "smooth") return "session-header-reveal flex items-center gap-1.5";
  return "contents";
};

export function WorkspaceSessionHeader({
  workspace,
  record,
  repoActions,
  viewControls,
  onArchive,
  isArchiving,
  chromeReveal = "default",
  startupTitleFallback = null,
}: Props): ReactElement {
  const shortcutRegistry = use(CommandPaletteRegistryContext);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const renameMounted = useDialogPresence(renaming);
  const actionsButton = useRef<HTMLButtonElement>(null);
  const hasRecordTitle =
    Boolean(record.manualTitle?.trim()) || Boolean(record.generatedTitle?.trim());
  const title =
    !hasRecordTitle && startupTitleFallback?.trim()
      ? startupTitleFallback.trim()
      : workspaceSessionTitle(record);
  const workingDirectory = workspaceSessionWorkingDirectory(workspace, record);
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
      {shortcutRegistry ? (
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
            {repoActions}
            {record.roleSnapshot ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    role="img"
                    aria-label={workspaceSessionRoleKindLabel(record.roleSnapshot)}
                    tabIndex={0}
                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Bot className="size-3.5" aria-hidden="true" />
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom">{record.roleSnapshot.name}</TooltipContent>
              </Tooltip>
            ) : null}
            <WorkingDirectoryButton key={workingDirectory} directory={workingDirectory} />
            <div className="flex items-center">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">
                    <SessionActionButton
                      aria-label="Archive session"
                      disabled={isArchiving}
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
                    disabled={isArchiving}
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
            <SessionOpenInAction
              contextMode={contextMode}
              targetPath={workingDirectory}
              targetLabel={contextMode === "repository" ? "repository root" : "workspace worktree"}
              disabledReason={
                workingDirectory ? null : "The selected working directory is unavailable."
              }
            />
          </div>
        }
        viewControls={<div className={chromeRevealClass(chromeReveal)}>{viewControls}</div>}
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
}

function WorkingDirectoryButton({ directory }: { directory: string | null }): ReactElement {
  const { copied, copyToClipboard } = useCopyToClipboard();

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Copy working directory"
            disabled={!directory}
            onClick={() => {
              if (directory) void copyToClipboard(directory);
            }}
          >
            {copied ? (
              <Check className="size-3.5 text-success-icon" aria-hidden="true" />
            ) : (
              <Folder className="size-3.5" aria-hidden="true" />
            )}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-96 break-all">
        <p>{copied ? "Copied" : "Copy working directory"}</p>
        <p className="mt-1 font-mono text-xs">{directory ?? "Working directory unavailable"}</p>
      </TooltipContent>
    </Tooltip>
  );
}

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
  workingDirectory: string | null;
  isArchiving: boolean;
  onRename(): void;
  onArchive(): void;
}): null {
  const active = useSessionViewActive();
  const readKey = workspaceSessionReadKey(workspace.workspaceId, record);
  const unread = useSessionUnreadKey(readKey);
  const setUnread = useSetSessionUnreadKey();
  const { copyToClipboard } = useCopyToClipboard();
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
              if (record.externalSessionId) void copyToClipboard(record.externalSessionId);
            },
          },
          {
            id: "chat-copy-path" as const,
            label: "Copy working directory",
            disabledReason: () =>
              workingDirectory ? null : "The working directory is unavailable.",
            run: () => {
              if (workingDirectory) void copyToClipboard(workingDirectory);
            },
          },
        ]
      : []
    ).map((command) => ({
      ...command,
      icon: Pencil,
      keywords: [command.label],
      target: { kind: "chat", key: record.id },
    })),
  );
  return null;
}
