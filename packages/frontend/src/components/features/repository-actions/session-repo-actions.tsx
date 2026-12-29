import type { RepoAction } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { type ReactElement, useCallback } from "react";
import { useSettingsModal } from "@/components/features/settings/settings-modal";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { repoActionsOf } from "@openducktor/frontend-core/terminals/repo-actions";
import { repoConfigQueryOptionsOrSkip } from "@openducktor/frontend-core/queries/workspace";
import type { ActiveWorkspace } from "@/types/state-slices";
import { RepoActionsSplitButton } from "./repo-actions-split-button";

type Props = {
  runnerId: string | null;
  workspace: Pick<ActiveWorkspace, "workspaceId">;
  terminal: { startBlockedReason: string | null; onRunAction: (action: RepoAction) => void };
};

/** The session top bar control that runs repository actions in new terminals. */
export function SessionRepoActions({ runnerId, workspace, terminal }: Props): ReactElement | null {
  // A settings save invalidates this query, so new actions show without a reload.
  const { data: repoConfig, error } = useQuery(
    repoConfigQueryOptionsOrSkip(runnerId ? workspace.workspaceId : null, runnerId),
  );
  const { openSettings } = useSettingsModal();
  const { workspaceId } = workspace;
  const manageActions = useCallback(
    (): void => openSettings({ deepLink: { kind: "repository-actions", workspaceId } }),
    [openSettings, workspaceId],
  );
  if (!repoConfig)
    return error ? (
      <ActionsUnavailable message={`Could not load repository actions: ${errorMessage(error)}`} />
    ) : null;
  const repoActions = repoActionsOf(repoConfig);
  if (repoActions.kind === "blocked")
    return (
      <ActionsUnavailable message={`Repository actions are blocked. ${repoActions.problem}`} />
    );
  return (
    <RepoActionsSplitButton
      actions={repoActions.actions}
      disabledReason={terminal.startBlockedReason}
      onRunAction={terminal.onRunAction}
      onManageActions={manageActions}
    />
  );
}

function ActionsUnavailable({ message }: { message: string }): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 w-7 px-0 shadow-none"
            aria-label="Repository actions unavailable"
            disabled
          >
            <Play className="size-3.5" aria-hidden="true" />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-64">
        {message}
      </TooltipContent>
    </Tooltip>
  );
}
