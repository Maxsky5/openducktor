import type { WorkspaceSession } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  SESSION_PULL_REQUEST_MERGE_ACTION_LABEL,
  sessionPullRequestMergeActionChoiceKey,
  useSessionPullRequestMergeAction,
} from "@openducktor/frontend-core/sessions/pull-requests/session-pull-request-merge-action";
import { type ReactElement, useId, useState } from "react";
import { Combobox } from "@/components/ui/combobox";

/** The per-session choice of what happens when the linked pull request merges. */
export function WorkspaceSessionPullRequestMergeChoice({
  workspaceId,
  record,
}: {
  workspaceId: string;
  record: WorkspaceSession;
}): ReactElement | null {
  const labelId = useId();
  const { supported, value, choices, setAction } = useSessionPullRequestMergeAction(
    workspaceId,
    record,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!supported) return null;
  return (
    <div data-testid="session-details-pull-request-merge" className="grid gap-1.5 px-2.5 py-2">
      <span id={labelId} className="text-[11px] font-medium leading-none text-muted-foreground">
        {SESSION_PULL_REQUEST_MERGE_ACTION_LABEL}
      </span>
      <Combobox
        value={sessionPullRequestMergeActionChoiceKey(value)}
        options={choices.map(({ key, label, description }) => ({ value: key, label, description }))}
        searchable={false}
        disabled={saving}
        triggerAriaLabelledBy={labelId}
        onValueChange={(key) => {
          const choice = choices.find((entry) => entry.key === key);
          if (!choice || choice.value === value) return;
          setSaving(true);
          setError(null);
          setAction(choice.value)
            .catch((cause: unknown) => setError(errorMessage(cause)))
            .finally(() => setSaving(false));
        }}
      />
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
