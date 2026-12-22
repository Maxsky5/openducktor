import {
  effectiveWorkspaceSessionTargetBranch,
  type GitBranch,
  type GitTargetBranch,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  formatElapsedAgo,
  useMinuteClockLabel,
} from "@openducktor/frontend-core/lib/relative-time";
import { canonicalTargetBranch } from "@openducktor/frontend-core/lib/target-branch";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import {
  ARCHIVED_CHATS_TEXT,
  isArchivedWorktreeRemoved,
  type useRestoreWorkspaceSession,
} from "@openducktor/frontend-core/workspace-sessions/archived-workspace-sessions";
import { worktreeFolderName } from "@openducktor/frontend-core/workspace-sessions/create/workspace-session-worktree-rules";
import { LoaderCircle, RotateCcw } from "lucide-react";
import { type ReactElement, useRef } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { ShortcutButton, ShortcutScope } from "@/features/shortcuts/shortcut-controls";
import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import { cn } from "@/lib/utils";
import { RestoreBranchMenu } from "./workspace-session-restore-branch-menu";

/** One archived session: its title, a line about its age and its work location, and Restore. */
export function ArchivedSessionRow({
  record,
  defaultTarget,
  branches,
  restore,
  busy,
}: {
  record: WorkspaceSession;
  defaultTarget: GitTargetBranch | null;
  branches: GitBranch[];
  restore: ReturnType<typeof useRestoreWorkspaceSession>;
  /** True while a restore or a list read runs. */
  busy: boolean;
}): ReactElement {
  const title = workspaceSessionTitle(record);
  const root = useRef<HTMLDivElement>(null);
  const isLastRestore = restore.variables?.sessionId === record.id;
  const needsWorktree = isArchivedWorktreeRemoved(record);
  const target = effectiveWorkspaceSessionTargetBranch(
    record.executionTarget.kind,
    record.targetBranch,
    defaultTarget,
  );
  const run = (targetBranch?: GitTargetBranch): void =>
    restore.mutate({ sessionId: record.id, ...(targetBranch && { targetBranch }) });
  const shortcutOwner = useLocalShortcuts(root, [
    {
      id: "chat-restore" as const,
      run: () => run(),
      disabledReason: busy ? "Restore is pending." : null,
      localOnly: true,
    },
  ]);
  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <div ref={root} className="border-t border-border py-2.5 group-first:border-t-0">
        <div className="flex items-center gap-3">
          <AgentRuntimeIcon runtimeKind={record.runtimeKind} className="size-4" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium" title={title}>
              {title}
            </p>
            <ArchivedSessionSummary
              record={record}
              worktreeSource={needsWorktree ? target : null}
            />
          </div>
          <div className="flex shrink-0 items-center">
            <ShortcutButton
              shortcutId="chat-restore"
              size="sm"
              variant="outline"
              className={cn("h-7 gap-1.5 px-2.5 shadow-none", needsWorktree && "rounded-r-none")}
              disabled={busy}
              aria-label={`Restore ${title}`}
              onClick={() => run()}
            >
              {isLastRestore && restore.isPending ? (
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
                disabled={busy}
                onRestore={run}
              />
            ) : null}
          </div>
        </div>
        {isLastRestore && restore.error ? (
          // Below the title. The icon and Restore stay in place.
          <p role="alert" className="mt-1 pl-7 text-xs text-destructive">
            {errorMessage(restore.error)}
          </p>
        ) : null}
      </div>
    </ShortcutScope>
  );
}

/** The age, the worktree, and the role in one line. The title keeps the full path. */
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
  const worktree = (): string | null => {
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
      {[age, worktree(), roleSnapshot?.name].filter(Boolean).join(" · ")}
    </p>
  );
}
