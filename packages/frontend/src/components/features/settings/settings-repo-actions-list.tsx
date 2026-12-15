import {
  effectiveDefaultActionId,
  type RepoAction,
  type RepoActions,
} from "@openducktor/contracts";
import { ChevronDown, ChevronUp, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import { REPO_ACTION_ICONS } from "@/components/features/repository-actions/repo-action-icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useDialogPresence } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  addRepoAction,
  createRepoAction,
  deleteRepoAction,
  moveRepoAction,
  type RepoActionFields,
  setDefaultRepoAction,
  updateRepoAction,
} from "./repo-actions-draft";
import {
  type SharedSetting,
  useSharedSettings,
} from "./repository-sharing/repository-sharing-context";
import { SharingControl, SharingHint } from "./repository-sharing/sharing-control";
import { RepoActionDialog } from "./settings-repo-action-dialog";

const actionTarget = (entry: string) => ({ name: "actions", entry }) as const;

/** True when the action is in the repository, so it moves inside the repository group. */
const isInRepository = (setting: SharedSetting | null) =>
  setting !== null && setting.status !== "local";

type UpdateRepoActions = (updater: (current: RepoActions) => RepoActions) => void;

type Props = {
  actions: RepoActions;
  isDisabled: boolean;
  onUpdateActions: UpdateRepoActions;
};

type ActionEditor = {
  /** A new key for each open gives the dialog a new form state. */
  key: number;
  open: boolean;
  action: RepoAction | null;
};

export function RepoActionsList({ actions, isDisabled, onUpdateActions }: Props): ReactElement {
  const [editor, setEditor] = useState<ActionEditor | null>(null);
  const isEditorMounted = useDialogPresence(editor?.open ?? false);
  const sharingOf = useSharedSettings();
  const hasActions = actions.items.length > 0;
  const defaultActionId = effectiveDefaultActionId(actions.items, actions.defaultActionId);
  const rows = actions.items.map((action) => ({
    action,
    sharing: sharingOf(actionTarget(action.id)),
  }));
  const canShare = rows.some(({ sharing }) => sharing !== null);

  const openEditor = (action: RepoAction | null): void => {
    setEditor((current) => ({ key: (current?.key ?? 0) + 1, open: true, action }));
  };

  const closeEditor = (): void => {
    setEditor((current) => (current ? { ...current, open: false } : current));
  };

  const saveEditor = (fields: RepoActionFields): void => {
    const editedAction = editor?.action ?? null;
    if (editedAction) {
      onUpdateActions((current) => updateRepoAction(current, editedAction.id, fields));
    } else {
      const action = createRepoAction(fields);
      onUpdateActions((current) => addRepoAction(current, action));
    }
    closeEditor();
  };

  const addButton = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={isDisabled}
      onClick={() => openEditor(null)}
    >
      <Plus className="size-4" />
      Add action
    </Button>
  );

  return (
    <div className="@container grid min-w-0 gap-3">
      <div className="flex items-start justify-between gap-3 @max-md:flex-col">
        <div className="grid gap-1">
          <h3 className="text-sm font-medium text-foreground">Actions</h3>
          <p className="text-xs text-muted-foreground">
            Actions are repository commands that you run from the session top bar. Each run opens a
            new terminal. The list order is the menu order and the run order on worktree creation.
            {canShare
              ? " The actions in the repository come first, then your local actions. An action moves up or down inside its group."
              : null}
          </p>
        </div>
        {hasActions ? addButton : null}
      </div>

      {hasActions ? (
        <TooltipProvider>
          <ul
            aria-label="Actions"
            className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card"
          >
            {rows.map(({ action, sharing }, index) => {
              const inRepository = isInRepository(sharing);
              const sameGroup = (other: (typeof rows)[number] | undefined) =>
                other !== undefined && isInRepository(other.sharing) === inRepository;
              return (
                <RepoActionRow
                  key={action.id}
                  action={action}
                  isDefault={action.id === defaultActionId}
                  isFirst={!sameGroup(rows[index - 1])}
                  isLast={!sameGroup(rows[index + 1])}
                  isDisabled={isDisabled}
                  onEdit={() => openEditor(action)}
                  onUpdateActions={onUpdateActions}
                />
              );
            })}
          </ul>
        </TooltipProvider>
      ) : (
        <div className="flex items-center justify-between gap-3 rounded-md border border-dashed border-border bg-well-40 p-3">
          <p className="text-sm text-muted-foreground">No actions yet.</p>
          {addButton}
        </div>
      )}

      {editor && isEditorMounted ? (
        <RepoActionDialog
          key={editor.key}
          open={editor.open}
          action={editor.action}
          onOpenChange={(open) => {
            if (!open) closeEditor();
          }}
          onSave={saveEditor}
        />
      ) : null}
    </div>
  );
}

function RepoActionRow({
  action,
  isDefault,
  isFirst,
  isLast,
  isDisabled,
  onEdit,
  onUpdateActions,
}: {
  action: RepoAction;
  isDefault: boolean;
  isFirst: boolean;
  isLast: boolean;
  isDisabled: boolean;
  onEdit: () => void;
  onUpdateActions: UpdateRepoActions;
}): ReactElement {
  const Icon = REPO_ACTION_ICONS[action.icon].icon;
  const target = actionTarget(action.id);

  return (
    <li className="grid gap-1 px-3 py-2.5">
      <div className="flex items-center gap-3 @max-md:flex-wrap">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
          <Icon className="size-4" aria-hidden="true" />
        </span>

        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-medium text-foreground">{action.name}</span>
            {isDefault ? <Badge variant="secondary">Default</Badge> : null}
            {action.runOnWorktreeCreate ? (
              <Badge variant="outline" className="font-normal text-muted-foreground">
                Runs on worktree creation
              </Badge>
            ) : null}
            {action.waitBeforeAgentStart ? (
              <Badge variant="outline" className="font-normal text-muted-foreground">
                Agent waits
              </Badge>
            ) : null}
          </div>
          <code className="truncate font-mono text-xs text-muted-foreground" title={action.command}>
            {firstCommandLine(action.command)}
          </code>
        </div>

        <div className="flex shrink-0 items-center gap-1 @max-md:w-full @max-md:justify-end">
          <RowButton
            label={`Move ${action.name} up`}
            tooltip="Move up"
            disabled={isDisabled || isFirst}
            onClick={() => onUpdateActions((current) => moveRepoAction(current, action.id, "up"))}
          >
            <ChevronUp />
          </RowButton>
          <RowButton
            label={`Move ${action.name} down`}
            tooltip="Move down"
            disabled={isDisabled || isLast}
            onClick={() => onUpdateActions((current) => moveRepoAction(current, action.id, "down"))}
          >
            <ChevronDown />
          </RowButton>
          {isDefault ? (
            <RowTooltip label="Default action">
              <span
                role="img"
                aria-label={`${action.name} is the default action`}
                className="flex size-8 shrink-0 items-center justify-center text-warning-accent"
              >
                <Star aria-hidden="true" className="size-4 fill-current" />
              </span>
            </RowTooltip>
          ) : (
            <RowButton
              label={`Set ${action.name} as default`}
              tooltip="Set as default"
              disabled={isDisabled}
              onClick={() => onUpdateActions((current) => setDefaultRepoAction(current, action.id))}
            >
              <Star />
            </RowButton>
          )}
          <SharingControl target={target} label={action.name} iconOnly />
          <RowButton
            label={`Edit ${action.name}`}
            tooltip="Edit action"
            disabled={isDisabled}
            onClick={onEdit}
          >
            <Pencil />
          </RowButton>
          <RowButton
            label={`Delete ${action.name}`}
            tooltip="Delete action"
            destructive
            disabled={isDisabled}
            onClick={() => onUpdateActions((current) => deleteRepoAction(current, action.id))}
          >
            <Trash2 />
          </RowButton>
        </div>
      </div>
      <SharingHint target={target} showUntrusted={false} className="pl-11" />
    </li>
  );
}

function RowTooltip({ label, children }: { label: string; children: ReactElement }): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

/** An icon button of an action row, with its short label in a tooltip. */
function RowButton({
  label,
  tooltip,
  destructive = false,
  disabled,
  onClick,
  children,
}: {
  /** The label for screen readers, with the name of the action. */
  label: string;
  tooltip: string;
  destructive?: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <RowTooltip label={tooltip}>
      <Button
        type="button"
        variant={destructive ? "destructiveGhost" : "ghost"}
        size="icon"
        className="size-8"
        disabled={disabled}
        aria-label={label}
        onClick={onClick}
      >
        {children}
      </Button>
    </RowTooltip>
  );
}

function firstCommandLine(command: string): string {
  const newlineIndex = command.indexOf("\n");
  return newlineIndex === -1 ? command : command.slice(0, newlineIndex);
}
