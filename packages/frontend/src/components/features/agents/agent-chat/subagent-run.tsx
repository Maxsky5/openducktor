import type { RunnerWorkspaceRef, SubagentRun } from "@openducktor/contracts";
import { useSubagentAction } from "@openducktor/frontend-core/sessions/session-view/use-subagent-action";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import { runFacts } from "@openducktor/frontend-core/sessions/session-view/subagent-run-details";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { SessionFact } from "./session-preview-popover";

export function SubagentFacts({ run, prompt }: { run: SubagentRun; prompt?: string }) {
  const profiles = useHostRuntimeProfiles();
  return (
    <>
      {runFacts(run, profiles, prompt).map(({ label, value }) => (
        <SessionFact key={label} label={label}>
          <span className="wrap-anywhere whitespace-pre-wrap select-text">{value}</span>
        </SessionFact>
      ))}
    </>
  );
}

export function SubagentAction({ scope, run }: { scope: RunnerWorkspaceRef; run: SubagentRun }) {
  const action = useSubagentAction(scope, run);
  const warningId = useId();
  if (!action.errors.length && !action.label) return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 border-t border-border px-3 py-1.5 text-xs">
      {action.errors.length > 0 && (
        <p role="alert" className="w-full wrap-anywhere whitespace-pre-line text-destructive">
          {action.errors.join("\n")}
        </p>
      )}
      {action.warning && (
        <p id={warningId} className="min-w-32 flex-1 text-warning-muted">
          {action.warning}
        </p>
      )}
      {action.label && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          aria-label={`${action.label} · ${run.title}`}
          aria-describedby={action.warning ? warningId : undefined}
          disabled={action.pending}
          onClick={action.submit}
        >
          {action.pending ? "Please wait…" : action.label}
        </Button>
      )}
    </div>
  );
}
