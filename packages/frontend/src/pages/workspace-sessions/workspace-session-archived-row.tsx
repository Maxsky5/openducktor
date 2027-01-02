import { RunnerOwner } from "@/components/features/runners/runner-owner";
import {
  effectiveWorkspaceSessionTargetBranch,
  type GitBranch,
  type GitTargetBranch,
  type WorkspaceSession,
} from "@openducktor/contracts";
import {
  formatElapsedAgo,
  useMinuteClockLabel,
} from "@openducktor/frontend-core/lib/relative-time";
import { canonicalTargetBranch } from "@openducktor/frontend-core/lib/target-branch";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import {
  ARCHIVED_CHATS_TEXT,
  isArchivedSessionFolderDeleted,
  isArchivedWorktreeRemoved,
} from "@openducktor/frontend-core/workspace-sessions/archived-workspace-sessions";
import { worktreeFolderName } from "@openducktor/frontend-core/workspace-sessions/create/workspace-session-worktree-rules";
import { LoaderCircle, RotateCcw } from "lucide-react";
import { memo, type ReactElement, useRef } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { ShortcutButton, ShortcutScope } from "@/features/shortcuts/shortcut-controls";
import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import { cn } from "@/lib/utils";
import { RestoreBranchMenu } from "./workspace-session-restore-branch-menu";

/** One archived session: its title, a line about its age and its work location, and Restore. */
export const ArchivedSessionRow = memo(function ArchivedSessionRow({
  record,
  defaultTarget,
  branches,
  blocked,
  restoringId,
  onRestore,
}: {
  record: WorkspaceSession;
  blocked: string | null;
  defaultTarget: GitTargetBranch | null;
  branches: GitBranch[];
  /** The session whose restore runs, or null. One restore runs at a time. */
  restoringId: string | null;
  onRestore: (record: WorkspaceSession, targetBranch?: GitTargetBranch) => void;
}): ReactElement {
  const title = workspaceSessionTitle(record);
  const root = useRef<HTMLDivElement>(null);
  const busy = restoringId !== null;
  const needsWorktree = isArchivedWorktreeRemoved(record);
  const target = effectiveWorkspaceSessionTargetBranch(
    record.executionTarget.kind,
    record.targetBranch,
    defaultTarget,
  );
  const shortcutOwner = useLocalShortcuts(root, [
    {
      id: "chat-restore" as const,
      run: () => onRestore(record),
      disabledReason: blocked ?? (busy ? "Restore is pending." : null),
      localOnly: true,
    },
  ]);
  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <div
        ref={root}
        className="flex h-full items-center gap-3 border-t border-border group-data-first:border-t-transparent"
      >
        <AgentRuntimeIcon runtimeKind={record.runtimeKind} className="size-4" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={title}>
            {title}
          </p>
          <div className="flex items-center gap-2">
            <RunnerOwner runnerId={record.runnerId} />
            <ArchivedSessionSummary
              record={record}
              worktreeSource={needsWorktree ? target : null}
            />
          </div>
        </div>
        <div className="flex shrink-0 items-center">
          <ShortcutButton
            shortcutId="chat-restore"
            size="sm"
            variant="outline"
            className={cn("h-7 gap-1.5 px-2.5 shadow-none", needsWorktree && "rounded-r-none")}
            disabled={busy || !!blocked}
            aria-label={`Restore ${title}`}
            onClick={() => onRestore(record)}
          >
            {restoringId === record.id ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <RotateCcw className="size-3.5" />
            )}
            {ARCHIVED_CHATS_TEXT.restore}
          </ShortcutButton>
          {needsWorktree ? (
            <RestoreBranchMenu
              title={title}
              target={target}
              defaultTarget={defaultTarget}
              branches={branches}
              disabled={busy || !!blocked}
              onRestore={(targetBranch) => onRestore(record, targetBranch)}
            />
          ) : null}
        </div>
      </div>
    </ShortcutScope>
  );
});

/** The age, the worktree or the deleted folder, and the role in one line. The title keeps the full path. */
function ArchivedSessionSummary({
  record,
  worktreeSource,
}: {
  record: WorkspaceSession;
  /** The branch that a new worktree starts from when the archive removed the worktree. */
  worktreeSource: GitTargetBranch | null;
}): ReactElement {
  const { archivedAt, executionTarget, roleSnapshot } = record;
  const age = useMinuteClockLabel((now) =>
    archivedAt === null ? null : formatElapsedAgo(now - archivedAt),
  );
  const folder = (): string | null => {
    if (isArchivedSessionFolderDeleted(record)) return ARCHIVED_CHATS_TEXT.sessionFolderDeleted;
    if (worktreeSource) return `New worktree from ${canonicalTargetBranch(worktreeSource)}`;
    if (isArchivedWorktreeRemoved(record)) return "New worktree";
    if (executionTarget.kind !== "local_worktree") return null;
    return worktreeFolderName(executionTarget.workingDirectory);
  };
  return (
    <p
      className="truncate text-xs leading-5 text-muted-foreground"
      title={executionTarget.workingDirectory}
    >
      {[age, folder(), roleSnapshot?.name].filter(Boolean).join(" · ")}
    </p>
  );
}
