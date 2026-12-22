import type { WorkspaceSession } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  SESSION_PULL_REQUEST_MERGE_ACTION_LABEL,
  SESSION_PULL_REQUEST_MERGE_ACTION_SHORT_LABEL,
  useSessionPullRequestMergeAction,
} from "@openducktor/frontend-core/sessions/pull-requests/session-pull-request-merge-action";
import { ChevronDown, GitMerge, LoaderCircle } from "lucide-react";
import { type ReactElement, useState } from "react";
import { Combobox } from "@/components/ui/combobox";

/** The row of the session details that sets what happens when the linked pull request merges. */
export function WorkspaceSessionPullRequestMergeChoice({
  workspaceId,
  record,
}: {
  workspaceId: string;
  record: WorkspaceSession;
}): ReactElement | null {
  const control = useSessionPullRequestMergeAction(workspaceId, record);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!control) return null;
  const { choices, selected, save } = control;
  const Indicator = saving ? LoaderCircle : ChevronDown;
  return (
    <div data-testid="session-details-pull-request-merge">
      <Combobox
        value={selected.value}
        options={choices}
        searchable={false}
        listLabel={SESSION_PULL_REQUEST_MERGE_ACTION_LABEL}
        trigger={
          <button
            type="button"
            title={`${SESSION_PULL_REQUEST_MERGE_ACTION_LABEL}: ${selected.label}`}
            disabled={saving}
            className="group flex h-8 w-full items-center justify-between gap-2.5 rounded-lg px-2.5 text-left transition-colors hover:bg-accent/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent/55"
          >
            <span className="flex shrink-0 items-center gap-2.5">
              <GitMerge className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="text-[12.5px] font-medium leading-none text-foreground">
                {SESSION_PULL_REQUEST_MERGE_ACTION_SHORT_LABEL}
              </span>
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground group-hover:text-foreground">
              <span className="truncate text-xs">{selected.shortLabel}</span>
              <Indicator
                className={saving ? "size-3.5 shrink-0 animate-spin" : "size-3.5 shrink-0"}
                aria-hidden="true"
              />
            </span>
          </button>
        }
        onValueChange={(value) => {
          const choice = choices.find((entry) => entry.value === value);
          if (!choice || choice.value === selected.value) return;
          setSaving(true);
          setError(null);
          save(choice)
            .catch((cause: unknown) => setError(errorMessage(cause)))
            .finally(() => setSaving(false));
        }}
      />
      {error ? (
        <p role="alert" className="px-2.5 pb-1.5 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
