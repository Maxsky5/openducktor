import {
  INVALID_ROUTINE_TOOL_RESULT_MESSAGE,
  isInvalidRoutineToolResult,
  readRoutineToolResult,
  type TranscriptRoutine,
  transcriptRoutineFacts,
} from "@openducktor/frontend-core/sessions/messages/routine-tool-call";
import type { ComponentProps, ReactElement } from "react";
import { useNavigate } from "react-router";
import { OpenTaskDetailsButton } from "@/components/features/tasks/open-task-details-button";
import { useWorkspacePreviewTransitionGuard } from "@/components/layout/workspace-preview-transition-guard";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { routinePath } from "@/features/routines/routine-routes";
import { RegularToolMessage } from "./agent-chat-regular-tool-message";

/** The Routine as the call saved it. The Routines page shows its current state. */
function RoutineResultCard({ routine }: { routine: TranscriptRoutine }): ReactElement {
  const navigate = useNavigate();
  const { run: guardTransition } = useWorkspacePreviewTransitionGuard();
  const { workspaceId, routineId } = routine;
  return (
    <Card className="mb-3 min-w-0 max-w-2xl overflow-hidden" data-routine-id={routineId}>
      <CardHeader className="flex-row flex-wrap items-center gap-2 space-y-0 px-4 pt-4">
        <CardTitle className="min-w-0 break-words">{routine.name}</CardTitle>
        <OpenTaskDetailsButton
          label={`Open Routine ${routine.name}`}
          onClick={() =>
            guardTransition(() => void navigate(routinePath({ workspaceId, routineId })))
          }
        />
      </CardHeader>
      <CardContent className="flex flex-col gap-3 px-4 py-4">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2">
          {transcriptRoutineFacts(routine).map(({ label, value }) => (
            <div key={label} className="flex min-w-0 flex-col">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-sm wrap-anywhere">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="line-clamp-3 text-sm whitespace-pre-line text-muted-foreground wrap-anywhere">
          {routine.prompt}
        </p>
      </CardContent>
    </Card>
  );
}

/** The tool line of a call that creates or changes a Routine, then the card of the Routine. */
export function AgentChatRoutineTool({
  meta,
  displayName,
  ...row
}: Omit<ComponentProps<typeof RegularToolMessage>, "displayName"> & {
  displayName: string;
}): ReactElement {
  const routine = readRoutineToolResult(meta);
  return (
    <section aria-label={displayName} className="flex min-w-0 flex-col gap-2">
      <RegularToolMessage meta={meta} displayName={displayName} {...row} />
      {routine ? <RoutineResultCard routine={routine} /> : null}
      {isInvalidRoutineToolResult(meta, routine) ? (
        <p role="alert" className="text-sm text-destructive">
          {INVALID_ROUTINE_TOOL_RESULT_MESSAGE}
        </p>
      ) : null}
    </section>
  );
}
