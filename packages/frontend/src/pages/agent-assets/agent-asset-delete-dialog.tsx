import {
  type AgentAssetCopy,
  copyRuntimes,
} from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import { Trash2 } from "lucide-react";
import { type ReactElement, useId, useState } from "react";
import { toast } from "sonner";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { ConfirmDialog } from "@/components/features/confirm/confirm-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import {
  AFTER_DELETE_NOTICE,
  displayPath,
  KIND_LABELS,
  LEVEL_LABELS,
  placeLabel,
  runtimeList,
  TRACKED_FILE_NOTICE,
  WORKTREE_RULE,
} from "./agent-asset-labels";
import { useAgentAssetScope } from "./agent-asset-scope";

/** The runtimes, place, and file of a copy. */
function CopyText({ copy }: { copy: AgentAssetCopy }): ReactElement {
  const { repoPath } = useAgentAssetScope();
  const runtimes = copyRuntimes(copy);
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="flex items-center gap-1.5 text-sm">
        {runtimes.map((runtimeKind) => (
          <AgentRuntimeIcon key={runtimeKind} runtimeKind={runtimeKind} className="size-3.5" />
        ))}
        {runtimeList(runtimes)}
        <span className="text-xs text-muted-foreground">· {placeLabel(copy.definition)}</span>
      </span>
      {copy.definition.path ? (
        <span
          className="truncate font-mono text-xs text-muted-foreground"
          title={copy.definition.path}
        >
          {displayPath(copy.definition.path, repoPath)}
        </span>
      ) : null}
      {copy.definition.actions.delete ? null : (
        <span className="text-xs text-muted-foreground">
          Read-only here. Remove it from its source.
        </span>
      )}
    </span>
  );
}

const COPY_ROW_CLASS_NAME = "flex min-w-0 items-center gap-2.5 rounded-md border px-3 py-2";

/** The copy that the user chose to delete. The dialog always deletes it. */
function MainCopy({ copy }: { copy: AgentAssetCopy }): ReactElement {
  return (
    <li className={cn(COPY_ROW_CLASS_NAME, "border-destructive/50 bg-destructive/5")}>
      <Trash2 aria-hidden className="size-4 shrink-0 text-destructive" />
      <CopyText copy={copy} />
    </li>
  );
}

/** Another copy, which the user can add to the delete when the runtime lets OpenDucktor delete it. */
function SelectableCopy({
  copy,
  id,
  checked,
  onCheckedChange,
}: {
  copy: AgentAssetCopy;
  id: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}): ReactElement {
  const readOnly = !copy.definition.actions.delete;
  return (
    <li>
      <label
        htmlFor={id}
        className={cn(
          COPY_ROW_CLASS_NAME,
          "border-border transition-colors has-[[data-state=checked]]:border-destructive/50 has-[[data-state=checked]]:bg-destructive/5",
          readOnly ? undefined : "cursor-pointer hover:border-primary/40",
        )}
      >
        <Checkbox
          id={id}
          checked={checked}
          disabled={readOnly}
          onCheckedChange={(next) => onCheckedChange(next === true)}
        />
        <CopyText copy={copy} />
      </label>
    </li>
  );
}

export function AgentAssetDeleteDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  copy,
  otherCopies,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
  copy: AgentAssetCopy;
  otherCopies: readonly AgentAssetCopy[];
}): ReactElement {
  const { actions } = useAgentAssetScope();
  const optionId = useId();
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [alsoIds, setAlsoIds] = useState<ReadonlySet<string>>(() => new Set());
  const { definition } = copy;
  const readers = definition.readers;
  const kindLabel = KIND_LABELS[definition.kind].noun;
  const level = definition.level ? LEVEL_LABELS[definition.level].toLowerCase() : "runtime";
  const chosen = [
    copy,
    ...otherCopies.filter((other) => other.definition.actions.delete && alsoIds.has(other.id)),
  ];
  const chosenRuntimes = [...new Set(chosen.flatMap((item) => copyRuntimes(item)))];
  const sameLevel = chosen.every((item) => item.definition.level === definition.level);

  const confirm = async () => {
    setIsDeleting(true);
    setError(null);
    try {
      const failures = await actions.deleteCopies(chosen);
      if (failures.length > 0) {
        setError(
          failures
            .map((failure) =>
              failure.conflict
                ? failure.message
                : `${runtimeList(copyRuntimes(failure.copy))}: ${failure.message}`,
            )
            .join(" "),
        );
        return;
      }
      toast.success(`Deleted ${definition.name}`, { description: AFTER_DELETE_NOTICE });
      onOpenChange(false);
    } finally {
      setIsDeleting(false);
    }
  };

  const description = [
    sameLevel
      ? `This removes the ${level}-level ${kindLabel} of ${runtimeList(chosenRuntimes)}.`
      : `This removes ${chosen.length} copies of ${definition.name}.`,
    readers.length > 1 ? "One file serves all of these runtimes, so each of them loses it." : null,
    definition.kind === "skill" ? "The whole skill folder goes, with every file in it." : null,
  ]
    .filter((part) => part !== null)
    .join(" ");

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      title={`Delete ${definition.name}?`}
      description={description}
      icon={Trash2}
      impact={null}
      confirmLabel={chosen.length > 1 ? `Delete ${chosen.length} copies` : "Delete"}
      variant="destructive"
      pending={isDeleting}
      error={error}
      onConfirm={() => void confirm()}
    >
      <ul aria-label="Copies to delete" className="flex flex-col gap-1.5">
        <MainCopy copy={copy} />
      </ul>
      {definition.gitTracked ? (
        <p className="text-xs text-warning-surface-foreground">{TRACKED_FILE_NOTICE}</p>
      ) : null}
      {definition.level === "repository" ? (
        <p className="text-xs text-muted-foreground">{WORKTREE_RULE}</p>
      ) : null}
      {otherCopies.length > 0 ? (
        <fieldset className="flex flex-col gap-1.5 pt-1">
          <legend className="mb-1.5 text-sm font-medium">Also delete</legend>
          <ul className="flex flex-col gap-1.5">
            {otherCopies.map((other) => (
              <SelectableCopy
                key={other.id}
                copy={other}
                id={`${optionId}-${other.id}`}
                checked={alsoIds.has(other.id)}
                onCheckedChange={(checked) =>
                  setAlsoIds((current) => {
                    const next = new Set(current);
                    if (checked) next.add(other.id);
                    else next.delete(other.id);
                    return next;
                  })
                }
              />
            ))}
          </ul>
        </fieldset>
      ) : null}
    </ConfirmDialog>
  );
}
