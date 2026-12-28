import {
  effectiveDefaultActionId,
  type RepoAction,
  type RepoActions,
} from "@openducktor/contracts";
import { ChevronDown, ChevronUp, Pencil, Plus, Trash2 } from "lucide-react";
import type { ReactElement } from "react";
import { REPO_ACTION_ICONS } from "@/components/features/repository-actions/repo-action-icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useSettingsEditor } from "./use-settings-editor";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DefaultActionButton, RowButton } from "./settings-row-button";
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
  /** The default on the runner. It can be an action that only the runner has. */
  activeDefaultId: string | null;
  isDisabled: boolean;
  onUpdateActions: UpdateRepoActions;
};

/** The listed default action. Null when an action that only the runner has is the default. */
const listedDefaultId = (
  { items, defaultActionId }: RepoActions,
  activeDefaultId: string | null,
): string | null => {
  const isListed = (id: string | null) => items.some((action) => action.id === id);
  if (activeDefaultId !== null && !isListed(defaultActionId) && !isListed(activeDefaultId))
    return null;
  return effectiveDefaultActionId(items, defaultActionId);
};

export function RepoActionsList({
  actions,
  activeDefaultId,
  isDisabled,
  onUpdateActions,
}: Props): ReactElement {
  const { editor, show: openEditor, close: closeEditor } = useSettingsEditor<RepoAction | null>();
  const sharingOf = useSharedSettings();
  const hasActions = actions.items.length > 0;
  const defaultActionId = listedDefaultId(actions, activeDefaultId);
  const rows = actions.items.map((action) => ({
    action,
    sharing: sharingOf(actionTarget(action.id)),
  }));
  const canShare = rows.some(({ sharing }) => sharing !== null);

  const saveEditor = (fields: RepoActionFields): void => {
    const editedAction = editor?.value ?? null;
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
          <p className="text-sm text-muted-foreground">No workspace actions yet.</p>
          {addButton}
        </div>
      )}

      {editor ? (
        <RepoActionDialog
          key={editor.key}
          open={editor.open}
          action={editor.value}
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
          <DefaultActionButton
            name={action.name}
            isDefault={isDefault}
            disabled={isDisabled}
            onSelect={() => onUpdateActions((current) => setDefaultRepoAction(current, action.id))}
          />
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

function firstCommandLine(command: string): string {
  const newlineIndex = command.indexOf("\n");
  return newlineIndex === -1 ? command : command.slice(0, newlineIndex);
}
