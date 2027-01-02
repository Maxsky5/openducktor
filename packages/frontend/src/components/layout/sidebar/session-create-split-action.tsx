import {
  repositoryGitProviderContextQueryOptionsOrSkip,
  useServerProviderScope,
} from "@openducktor/frontend-core/queries/git-provider-context";
import { useQuery } from "@tanstack/react-query";
import type { ShortcutActionId } from "@openducktor/contracts";
import { Archive, ChevronDown, Download, Import, MessageCirclePlus, Plus } from "lucide-react";
import { ShortcutButton, ShortcutHint } from "@/features/shortcuts/shortcut-controls";
import { type ReactElement, type ReactNode, useRef, useState } from "react";
import { useSettingsModal } from "@/components/features/settings/settings-modal";
import {
  useWorkspaceDialogs,
  type WorkspaceDialogRequest,
} from "@/components/layout/workspace-dialogs-context";
import { useOpenNewWorkspaceSession } from "@/features/session-navigation/use-open-new-workspace-session";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MENU_ITEM_FOCUS_CLASS_NAME } from "@/components/ui/menu-item-focus";
import { useRequiredTaskWorkflowActions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { cn } from "@/lib/utils";
import {
  issueImportActionHint,
  issueImportActionLabel,
  issueImportBlockedReason,
  type IssueImportState,
  runIssueImport,
  toIssueImportState,
} from "@openducktor/frontend-core/tasks/issue-import/issue-import-provider";
import { hasTaskBoard } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { isKanbanTaskCreationDisabled } from "@openducktor/frontend-core/tasks/board/task-creation-availability";
import { useActiveWorkspace, useChecksState } from "@/state/app-state-provider";
import type { ActiveWorkspace } from "@/types/state-slices";

const SPLIT_LAYOUT = {
  regular: {
    root: "flex w-full",
    menu: "h-9 px-2.5",
    align: "end",
    side: "bottom",
  },
  compact: {
    root: "flex w-full justify-center",
    menu: "size-9 min-w-0 px-0",
    align: "start",
    side: "right",
  },
} as const;

function MenuItem({
  icon,
  shortcutId,
  label,
  title,
  disabled = false,
  onSelect,
}: {
  icon: ReactNode;
  shortcutId: ShortcutActionId | undefined;
  label: string;
  title?: string | undefined;
  disabled?: boolean;
  onSelect: () => void;
}): ReactElement {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn(
        "h-auto min-h-8 w-full justify-start gap-2 whitespace-normal px-2.5 py-1.5 text-left font-normal",
        MENU_ITEM_FOCUS_CLASS_NAME,
      )}
      disabled={disabled}
      title={title}
      aria-description={title}
      onClick={onSelect}
    >
      <span className="shrink-0 [&_svg]:size-4" aria-hidden="true">
        {icon}
      </span>
      <span className="min-w-0 text-sm">{label}</span>
      <ShortcutHint id={shortcutId} available={!disabled} />
    </Button>
  );
}

function SessionCreateMenuItems({
  workspace,
  importState,
  isTaskCreationDisabled,
  onOpenNewSession,
  onOpenDialog,
  onOpenGitSettings,
}: {
  workspace: ActiveWorkspace;
  importState: IssueImportState;
  isTaskCreationDisabled: boolean;
  onOpenNewSession: () => void;
  onOpenDialog: (dialog: WorkspaceDialogRequest) => void;
  onOpenGitSettings: () => void;
}): ReactElement {
  const archivedSessions = (
    <MenuItem
      shortcutId="archived-chats"
      icon={<Archive />}
      label="Archived sessions"
      onSelect={() => onOpenDialog({ kind: "archived_chats", workspace })}
    />
  );
  if (!hasTaskBoard(workspace)) return archivedSessions;
  return (
    <>
      <MenuItem
        shortcutId="new-chat"
        icon={<MessageCirclePlus />}
        label="New session"
        onSelect={onOpenNewSession}
      />
      <MenuItem
        shortcutId={importState.kind === "ready" ? "import-tasks" : undefined}
        icon={<Download />}
        label={issueImportActionLabel(importState)}
        title={issueImportActionHint(importState)}
        disabled={issueImportBlockedReason(importState) !== null || isTaskCreationDisabled}
        onSelect={() =>
          runIssueImport(importState, {
            openImport: (provider) => onOpenDialog({ kind: "import_tasks", workspace, provider }),
            openGitSettings: onOpenGitSettings,
          })
        }
      />
      {archivedSessions}
      <MenuItem
        shortcutId="import-chat"
        icon={<Import />}
        label="Import session from an external runtime"
        onSelect={() => onOpenDialog({ kind: "import_chat", workspace })}
      />
    </>
  );
}

/**
 * Expanded mode keeps New task as the main action, or New session in a workspace without a task
 * board. Compact mode puts the main action in the menu.
 *
 * Every action targets the active workspace, also while the list shows all workspaces.
 */
export function SessionCreateSplitAction({ compact = false }: { compact?: boolean }): ReactElement {
  const workspace = useActiveWorkspace();
  const { taskStoreCheck } = useChecksState();
  const { onCreateTask } = useRequiredTaskWorkflowActions();
  const { openSettings } = useSettingsModal();
  const { openWorkspaceDialog } = useWorkspaceDialogs();
  const openNewWorkspaceSession = useOpenNewWorkspaceSession();
  const gitProvider = useQuery(
    repositoryGitProviderContextQueryOptionsOrSkip(useServerProviderScope(workspace)),
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const isTaskCreationDisabled = isKanbanTaskCreationDisabled(workspace, taskStoreCheck);
  const layout = SPLIT_LAYOUT[compact ? "compact" : "regular"];
  const sessionWorkspace = workspace && !hasTaskBoard(workspace) ? workspace : null;
  const main = sessionWorkspace
    ? {
        shortcutId: "new-chat" as const,
        icon: MessageCirclePlus,
        label: "New session",
        disabled: false,
        run: () => openNewWorkspaceSession(sessionWorkspace.workspaceId),
      }
    : {
        shortcutId: "new-task" as const,
        icon: Plus,
        label: "New task",
        disabled: isTaskCreationDisabled,
        run: () => onCreateTask(),
      };
  const MainIcon = main.icon;
  const mainLabel = workspace ? `${main.label} in ${workspace.workspaceName}` : main.label;
  const menuLabel = workspace
    ? `More actions for ${workspace.workspaceName}`
    : "More create actions";

  const openDialog = (request: WorkspaceDialogRequest): void => {
    setMenuOpen(false);
    openWorkspaceDialog(request, menuTriggerRef.current);
  };

  return (
    <div className={layout.root}>
      {compact ? null : (
        <ShortcutButton
          shortcutId={main.shortcutId}
          type="button"
          className="h-9 flex-1 justify-start gap-2 rounded-r-none px-3 shadow-none"
          aria-label={mainLabel}
          title={mainLabel}
          disabled={main.disabled}
          onClick={main.run}
        >
          <MainIcon data-icon="inline-start" aria-hidden="true" />
          {main.label}
        </ShortcutButton>
      )}
      <Popover open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverTrigger asChild>
          <Button
            ref={menuTriggerRef}
            type="button"
            className={cn(
              "shadow-none",
              !compact && "rounded-l-none border-l border-primary-foreground/25",
              layout.menu,
            )}
            aria-label={menuLabel}
            title={menuLabel}
            disabled={!workspace}
          >
            {compact ? <Plus aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          </Button>
        </PopoverTrigger>
        <PopoverContent align={layout.align} side={layout.side} className="w-72 p-1.5">
          {workspace ? (
            <>
              {compact ? (
                <MenuItem
                  shortcutId={main.shortcutId}
                  icon={<MainIcon />}
                  label={main.label}
                  disabled={main.disabled}
                  onSelect={() => {
                    setMenuOpen(false);
                    // The menu item unmounts before the task dialog restores focus.
                    menuTriggerRef.current?.focus();
                    main.run();
                  }}
                />
              ) : null}
              <SessionCreateMenuItems
                workspace={workspace}
                importState={toIssueImportState(gitProvider.data, gitProvider.error)}
                isTaskCreationDisabled={isTaskCreationDisabled}
                onOpenNewSession={() => {
                  setMenuOpen(false);
                  openNewWorkspaceSession(workspace.workspaceId);
                }}
                onOpenDialog={openDialog}
                onOpenGitSettings={() => {
                  setMenuOpen(false);
                  openSettings({
                    deepLink: { kind: "repository-git", workspaceId: workspace.workspaceId },
                  });
                }}
              />
            </>
          ) : null}
        </PopoverContent>
      </Popover>
    </div>
  );
}
