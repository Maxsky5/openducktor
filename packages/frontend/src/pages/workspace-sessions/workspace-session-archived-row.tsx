import type { WorkspaceSession } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  formatElapsedAgo,
  formatElapsedShort,
  useMinuteClockLabel,
} from "@openducktor/frontend-core/lib/relative-time";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import {
  ARCHIVED_CHATS_TEXT,
  isArchivedWorktreeRemoved,
  type useRestoreWorkspaceSession,
} from "@openducktor/frontend-core/workspace-sessions/archived-workspace-sessions";
import { worktreeFolderName } from "@openducktor/frontend-core/workspace-sessions/create/workspace-session-worktree-rules";
import { Folder, FolderGit2, LoaderCircle, RotateCcw } from "lucide-react";
import { type ComponentProps, type ReactElement, useRef } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { ShortcutButton, ShortcutScope } from "@/features/shortcuts/shortcut-controls";
import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import { WorkspaceSessionRemovedWorktreeTarget } from "./workspace-session-removed-worktree-target";

type RemovedWorktreeTargetProps = ComponentProps<typeof WorkspaceSessionRemovedWorktreeTarget>;

/** One archived session: its title, where it worked, its age, and Restore. */
export function ArchivedSessionRow({
  workspaceId,
  record,
  defaultTarget,
  branches,
  restore,
  listFetching,
}: {
  workspaceId: string;
  record: WorkspaceSession;
  defaultTarget: RemovedWorktreeTargetProps["defaultTarget"];
  branches: RemovedWorktreeTargetProps["branches"];
  restore: ReturnType<typeof useRestoreWorkspaceSession>;
  listFetching: boolean;
}): ReactElement {
  const title = workspaceSessionTitle(record);
  const root = useRef<HTMLDivElement>(null);
  const isLastRestore = restore.variables === record.id;
  const shortcutOwner = useLocalShortcuts(root, [
    {
      id: "chat-restore" as const,
      run: () => restore.mutate(record.id),
      disabledReason: restore.isPending || listFetching ? "Restore is pending." : null,
      localOnly: true,
    },
  ]);
  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <div
        ref={root}
        className="flex items-center gap-3 rounded-lg py-1.5 pr-1.5 pl-2.5 hover:bg-accent/40"
      >
        <AgentRuntimeIcon runtimeKind={record.runtimeKind} className="size-4" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={title}>
            {title}
          </p>
          <div className="flex h-6 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {isArchivedWorktreeRemoved(record) ? (
              <WorkspaceSessionRemovedWorktreeTarget
                workspaceId={workspaceId}
                record={record}
                defaultTarget={defaultTarget}
                branches={branches}
                disabled={restore.isPending}
                // A new target answers the last restore failure.
                onSaved={restore.reset}
              />
            ) : (
              <ArchivedSessionLocation target={record.executionTarget} />
            )}
            {record.roleSnapshot ? (
              <span className="min-w-0 truncate">· {record.roleSnapshot.name}</span>
            ) : null}
          </div>
          {isLastRestore && restore.error ? (
            <p role="alert" className="pb-1 text-xs text-destructive">
              {errorMessage(restore.error)}
            </p>
          ) : null}
        </div>
        {record.archivedAt === null ? null : <ArchivedAge archivedAt={record.archivedAt} />}
        <ShortcutButton
          shortcutId="chat-restore"
          size="sm"
          variant="ghost"
          disabled={restore.isPending || listFetching}
          aria-label={`Restore ${title}`}
          onClick={() => restore.mutate(record.id)}
        >
          {isLastRestore && restore.isPending ? (
            <LoaderCircle className="animate-spin" />
          ) : (
            <RotateCcw />
          )}
          {ARCHIVED_CHATS_TEXT.restore}
        </ShortcutButton>
      </div>
    </ShortcutScope>
  );
}

/** The folder of a worktree, or the repository. The title keeps the full path. */
function ArchivedSessionLocation({
  target,
}: {
  target: WorkspaceSession["executionTarget"];
}): ReactElement {
  const isWorktree = target.kind === "local_worktree";
  const Icon = isWorktree ? FolderGit2 : Folder;
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={target.workingDirectory}>
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">
        {isWorktree ? worktreeFolderName(target.workingDirectory) : "Repository"}
      </span>
    </span>
  );
}

function ArchivedAge({ archivedAt }: { archivedAt: number }): ReactElement {
  const age = useMinuteClockLabel((now) => formatElapsedShort(now - archivedAt));
  const sentence = useMinuteClockLabel((now) => `Archived ${formatElapsedAgo(now - archivedAt)}`);
  return (
    <span
      title={sentence ?? undefined}
      className="shrink-0 text-xs tabular-nums text-muted-foreground"
    >
      {age}
    </span>
  );
}
