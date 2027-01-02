import {
  INVALID_ROUTINE_TOOL_RESULT_MESSAGE,
  isInvalidRoutineToolResult,
  readRoutineToolResult,
} from "@openducktor/frontend-core/sessions/messages/routine-tool-call";
import { type ComponentProps, type ReactElement, useMemo } from "react";
import { RoutineCard } from "@/features/routines/routine-card";
import { RegularToolMessage } from "./agent-chat-regular-tool-message";

/** The tool line of a call that creates or changes a Routine, then the card of the Routine. */
export function AgentChatRoutineTool({
  meta,
  displayName,
  ...row
}: Omit<ComponentProps<typeof RegularToolMessage>, "displayName"> & {
  displayName: string;
}): ReactElement {
  const routine = useMemo(() => readRoutineToolResult(meta), [meta]);
  return (
    <section aria-label={displayName} className="flex min-w-0 flex-col gap-2">
      <RegularToolMessage meta={meta} displayName={displayName} {...row} />
      {routine ? <RoutineCard saved={routine} /> : null}
      {isInvalidRoutineToolResult(meta, routine) ? (
        <p role="alert" className="text-sm text-destructive">
          {INVALID_ROUTINE_TOOL_RESULT_MESSAGE}
        </p>
      ) : null}
    </section>
  );
}
