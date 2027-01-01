import type { TaskWorktreeRestoreSource } from "@openducktor/contracts";
import {
  restoreSourceKey,
  restoreSourceName,
  type WorktreeBranchChoice,
  worktreeChoiceCopy,
} from "@openducktor/frontend-core/git/task/use-task-worktree-recovery";
import { GitBranch, RotateCcw } from "lucide-react";
import { type ReactElement, useState } from "react";
import { ConfirmDialog } from "@/components/features/confirm/confirm-dialog";
import { OptionCard, OptionCardMark } from "@/components/ui/option-card";
import { RadioGroup } from "@/components/ui/radio-group";

const NO_SOURCES: readonly TaskWorktreeRestoreSource[] = [];

/** Asks for the branch of a worktree restore when the task has several branches, or none. */
export function WorktreeBranchDialog({
  choice,
}: {
  choice: WorktreeBranchChoice | null | undefined;
}): ReactElement {
  const [picked, setPicked] = useState<TaskWorktreeRestoreSource | null>(null);
  const sources = choice?.sources ?? NO_SOURCES;
  const source = sources.find((entry) => entry === picked) ?? sources[0];
  const copy = worktreeChoiceCopy(sources);
  return (
    <ConfirmDialog
      open={Boolean(choice)}
      onOpenChange={(open) => {
        if (!open) choice?.answer(null);
      }}
      title={copy.title}
      description={copy.description}
      icon={copy.kind === "restore" ? RotateCcw : GitBranch}
      impact={copy.warning ? { changes: [], warning: copy.warning } : null}
      confirmLabel={copy.confirmLabel}
      variant="default"
      pending={false}
      error={null}
      onConfirm={() => choice?.answer(source ?? null)}
    >
      {source && copy.kind === "restore" ? (
        <RadioGroup
          aria-label="Task branch"
          value={restoreSourceKey(source)}
          onValueChange={(key) =>
            setPicked(sources.find((entry) => restoreSourceKey(entry) === key) ?? null)
          }
          className="gap-2"
        >
          {sources.map((entry) => (
            <OptionCard
              key={restoreSourceKey(entry)}
              value={restoreSourceKey(entry)}
              className="flex items-center gap-2.5 px-3 py-2.5"
            >
              <GitBranch className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1 font-mono text-xs wrap-anywhere">
                {restoreSourceName(entry)}
              </span>
              <OptionCardMark />
            </OptionCard>
          ))}
        </RadioGroup>
      ) : null}
    </ConfirmDialog>
  );
}
