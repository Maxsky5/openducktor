import type { RepoAction } from "@openducktor/contracts";
import type { ReactElement } from "react";
import { REPO_ACTION_ICONS } from "@/components/features/repository-actions/repo-action-icons";
import { Badge } from "@/components/ui/badge";

/** The icon, the name, the badges, and the first command line of an action, for each action row. */
export function RepoActionSummary({
  action,
  isDefault,
  source,
}: {
  action: RepoAction;
  isDefault: boolean;
  /** Where the action comes from, for a list that mixes the sources. */
  source?: string | undefined;
}): ReactElement {
  const Icon = REPO_ACTION_ICONS[action.icon].icon;
  return (
    <>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
        <Icon className="size-4" aria-hidden="true" />
      </span>

      <div className="grid min-w-0 flex-1 gap-1">
        <div className="flex min-h-5.5 min-w-0 flex-wrap items-center gap-1.5">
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
        {source ? <span className="text-xs text-muted-foreground">{source}</span> : null}
      </div>
    </>
  );
}

function firstCommandLine(command: string): string {
  const newlineIndex = command.indexOf("\n");
  return newlineIndex === -1 ? command : command.slice(0, newlineIndex);
}
