import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import type { WorkspaceRecord } from "@openducktor/contracts";
import { RotateCcw } from "lucide-react";
import { type ReactElement, useId } from "react";
import { RunnerPicker } from "@/components/features/runners/runner-picker";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { workspaceScopeDetail } from "@/types/workspace-scope";

type OpenRepositoryChoicesProps = {
  closedWorkspaces: WorkspaceRecord[];
  disabled: boolean;
  reopeningId: string | null;
  error: string | null;
  onReopen: (workspaceId: string, runnerId: string | null) => void;
};

export function OpenRepositoryChoices({
  closedWorkspaces,
  disabled,
  reopeningId,
  error,
  onReopen,
}: OpenRepositoryChoicesProps): ReactElement {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="grid min-w-0 gap-3">
      <h3 id={headingId} className="text-sm font-medium">
        Reopen a workspace
      </h3>
      {closedWorkspaces.length > 0 ? (
        <ul className="min-w-0 divide-y divide-border overflow-hidden rounded-lg border border-border">
          {closedWorkspaces.map((workspace) => (
            <ReopenChoice
              key={workspace.workspaceId}
              disabled={disabled}
              reopening={reopeningId === workspace.workspaceId}
              workspace={workspace}
              onReopen={onReopen}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No closed workspaces.</p>
      )}
      {error ? (
        <Alert variant="destructive" className="wrap-anywhere">
          {error}
        </Alert>
      ) : null}
    </section>
  );
}

function ReopenChoice({
  workspace,
  disabled,
  reopening,
  onReopen,
}: Pick<OpenRepositoryChoicesProps, "disabled" | "onReopen"> & {
  workspace: WorkspaceRecord;
  reopening: boolean;
}): ReactElement {
  // Reopening needs no runner. An unavailable runner blocks only the work on its machine.
  const choice = useRunnerSelection(workspace);
  const { workspaceId, workspaceName } = workspace;
  const folder = workspaceScopeDetail(workspace);
  return (
    <li className="grid min-w-0 gap-3 p-3">
      <div className="flex min-w-0 items-center gap-3">
        <WorkspaceTile workspace={workspace} size="md" className="shrink-0" />
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate text-sm font-medium">{workspaceName}</span>
          <span className="truncate text-xs text-muted-foreground" title={folder}>
            {folder}
          </span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={`Reopen ${workspaceName}`}
          aria-busy={reopening}
          disabled={disabled}
          onClick={() => onReopen(workspaceId, choice.runnerId)}
        >
          {reopening ? <Spinner className="size-4" /> : <RotateCcw data-icon="inline-start" />}
          Reopen
        </Button>
      </div>
      <RunnerPicker
        choice={choice}
        disabled={disabled}
        label={`Runner for ${workspaceName}`}
        className="sm:ml-12"
      />
    </li>
  );
}
