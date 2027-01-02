import type { RoutineApprovalReview } from "@openducktor/contracts";
import { routineApprovalView } from "@openducktor/frontend-core/sessions/pending-input/routine-approval-model";
import type { ReactElement } from "react";
import { RoutinePromptView } from "@/features/routines/routine-prompt-view";
import { cn } from "@/lib/utils";

const TEXT_BOX =
  "max-h-56 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-muted px-2.5 py-2 text-sm text-foreground wrap-anywhere";
const LABEL = "text-xs text-muted-foreground";

/** The change of a Routine that an agent asks for, with every value that the approval saves. */
export function RoutineApprovalDetails({
  title,
  review,
}: {
  title: string | undefined;
  review: RoutineApprovalReview;
}): ReactElement {
  const { effect, prompt, facts, changes } = routineApprovalView(review);
  return (
    <div className="space-y-3">
      <div className="space-y-0.5">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="text-xs text-foreground">{effect}</p>
      </div>
      {prompt === null ? null : (
        <div className="space-y-1">
          <p className={LABEL}>Prompt</p>
          <RoutinePromptView prompt={prompt} className={TEXT_BOX} />
        </div>
      )}
      {facts.length > 0 ? (
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 @min-[30rem]/approval:grid-cols-2">
          {facts.map(({ label, value }) => (
            <div key={label} className="flex min-w-0 flex-col">
              <dt className={LABEL}>{label}</dt>
              <dd className="text-sm text-foreground wrap-anywhere">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {changes.length > 0 ? (
        <ul className="space-y-2">
          {changes.map(({ setting, before, after }) => (
            <li key={setting} className="space-y-1">
              <p className="text-sm font-medium text-foreground">{setting}</p>
              <div className="grid grid-cols-1 gap-2 @min-[30rem]/approval:grid-cols-2">
                <div className="min-w-0 space-y-0.5">
                  <p className={LABEL}>Before</p>
                  <p className={cn(TEXT_BOX, "text-muted-foreground")}>{before}</p>
                </div>
                <div className="min-w-0 space-y-0.5">
                  <p className={LABEL}>After</p>
                  <p className={TEXT_BOX}>{after}</p>
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
