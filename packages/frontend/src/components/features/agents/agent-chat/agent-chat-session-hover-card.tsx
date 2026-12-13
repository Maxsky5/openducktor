import { useSessionChipRuntime } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import { RUNTIME_DESCRIPTORS_BY_KIND, type SessionDirectoryEntry } from "@openducktor/contracts";
import { workspaceListQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useSessionAgent } from "@openducktor/frontend-core/sessions/session-agent";
import { formatElapsedAgo, useMinuteClock } from "@openducktor/frontend-core/lib/relative-time";
import { useQuery } from "@tanstack/react-query";
import { GitBranch } from "lucide-react";
import type { ReactElement } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { SessionIcon } from "./agent-chat-session-icon";
import { SessionFact, SessionFactBadge, SessionPreviewDetails } from "./session-preview-popover";

/**
 * The facts of a session in its hover card: its icon, title, and task; its workspace, its runtime
 * with its model and effort, and the branch of its folder; and its last activity. Every fact comes
 * from data that the chip already loaded, so the card shows all of them when it opens.
 */
export function SessionHoverCardBody({
  entry,
  branch,
}: {
  entry: SessionDirectoryEntry;
  /** The branch that the folder of the session has checked out, or null for a detached HEAD. */
  branch: string | null;
}): ReactElement {
  const workspaces = useQuery(workspaceListQueryOptions());
  const workspace =
    workspaces.data?.find(({ workspaceId }) => workspaceId === entry.address.workspaceId) ?? null;
  const agent = useSessionAgent(entry.address);
  const runtimeLabel =
    useSessionChipRuntime(entry)?.label ?? RUNTIME_DESCRIPTORS_BY_KIND[entry.runtimeKind].label;
  const now = useMinuteClock();
  const lastActivity = Date.parse(entry.lastActivityAt);
  return (
    <div data-testid="session-hover-card">
      <SessionPreviewDetails
        kind="session"
        icon={<SessionIcon address={entry.address} className="size-4" />}
        title={entry.displayName}
        subtitle={
          entry.taskId ? <span className="truncate font-mono">{entry.taskId}</span> : "Chat"
        }
      >
        {workspace ? (
          <SessionFact label="Workspace">
            <WorkspaceTile workspace={workspace} size="xs" className="size-4 shrink-0 rounded" />
            <span className="truncate">{workspace.workspaceName}</span>
          </SessionFact>
        ) : null}
        <SessionFact label="Model">
          <span role="img" aria-label={runtimeLabel} title={runtimeLabel} className="shrink-0">
            <AgentRuntimeIcon runtimeKind={entry.runtimeKind} className="size-3.5" />
          </span>
          <span className="truncate" title={agent?.modelName ?? runtimeLabel}>
            {agent?.modelName ?? runtimeLabel}
          </span>
          {entry.model?.variant ? <SessionFactBadge>{entry.model.variant}</SessionFactBadge> : null}
        </SessionFact>
        {branch ? (
          <SessionFact label="Branch">
            <GitBranch className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate font-mono font-normal" title={branch}>
              {branch}
            </span>
          </SessionFact>
        ) : null}
      </SessionPreviewDetails>
      {Number.isNaN(lastActivity) ? null : (
        <footer className="border-t border-border bg-muted/30 px-3.5 py-1.5 text-[11px] text-muted-foreground">
          Active {formatElapsedAgo(now - lastActivity)}
        </footer>
      )}
    </div>
  );
}
