import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  isSubagentWaitingForInput,
  readSubagentError,
  readSubagentSummary,
  SUBAGENT_WAITING_FOR_INPUT_LABEL,
  subagentDisplayName,
  subagentStatusLabel,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { useSubagentDuration } from "@openducktor/frontend-core/sessions/session-view/use-subagent-duration";
import {
  Check,
  ChevronRight,
  CircleAlert,
  CirclePause,
  CircleSlash,
  Clock,
  Cpu,
} from "lucide-react";
import { use, useId, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import {
  ChildRuntimeIcon,
  nativeRow,
  OpenSubagentContext,
} from "@/features/session-panels/session-child-rows";
import { cn } from "@/lib/utils";
import { ToolRunningBars } from "./agent-chat-tool-message-timing";
import { AgentChatTranscriptProse } from "./agent-chat-transcript-prose";

const statusMarks = {
  pending: <Clock className="size-4 text-muted-foreground" />,
  running: (
    <span className="inline-flex scale-150 text-info-muted">
      <ToolRunningBars />
    </span>
  ),
  waiting: <CirclePause className="size-4 text-warning-muted" />,
  completed: <Check className="size-4 text-success-muted" strokeWidth={2.5} />,
  cancelled: <CircleSlash className="size-4 text-cancelled-muted" />,
  error: <CircleAlert className="size-4 text-destructive" />,
};

type SubagentMessageProps = {
  meta: SubagentMeta;
  parentSession: AgentSessionTranscriptTarget | null;
  timeLabel: string;
  pendingCount: number;
};

function SubagentTiming({
  meta,
  pendingCount,
  timeLabel,
}: Pick<SubagentMessageProps, "meta" | "pendingCount" | "timeLabel">): ReactElement {
  const waiting = isSubagentWaitingForInput(meta, pendingCount);
  const status = waiting ? SUBAGENT_WAITING_FOR_INPUT_LABEL : subagentStatusLabel(meta.status);
  const duration = useSubagentDuration(meta);
  return (
    <>
      <span className="inline-flex size-4 shrink-0 items-center justify-center">
        {statusMarks[waiting ? "waiting" : meta.status]}
        <span className="sr-only">{status}</span>
      </span>
      {(duration || timeLabel) && (
        <span className="flex shrink-0 flex-col items-end gap-0.5 whitespace-nowrap tabular-nums">
          {duration && (
            <span className="text-[13px] leading-5 font-medium text-foreground">{duration}</span>
          )}
          {timeLabel && (
            <span className="text-xs font-normal text-muted-foreground">{timeLabel}</span>
          )}
        </span>
      )}
    </>
  );
}

export function SubagentMessage({
  meta,
  parentSession,
  timeLabel,
  pendingCount,
}: SubagentMessageProps): ReactElement {
  const open = use(OpenSubagentContext);
  const runtime = meta.sourceSession ?? parentSession;
  const row = runtime && open ? nativeRow(meta, runtime) : null;
  const descriptionId = useId();
  const error = readSubagentError(meta);

  const agent = subagentDisplayName(meta);
  const task = readSubagentSummary(meta) ?? agent;
  const details = [task !== agent && agent, meta.executionMode].filter(Boolean).join(" · ");
  const content = (
    <span
      id={descriptionId}
      className="flex min-w-0 flex-1 items-center gap-2.5 @max-[20rem]:gap-1.5"
    >
      {runtime ? (
        <ChildRuntimeIcon runtime={runtime} iconClassName="size-4.5" />
      ) : (
        <Cpu className="size-4.5 text-foreground" aria-hidden="true" />
      )}
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 whitespace-pre-wrap break-words text-sm font-medium text-foreground">
          {task}
        </span>
        {details && (
          <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground">
            {details}
          </span>
        )}
      </span>
      <SubagentTiming meta={meta} pendingCount={pendingCount} timeLabel={timeLabel} />
    </span>
  );

  const layout = "flex w-full items-center gap-2 px-3 py-2.5";
  return (
    <div className="w-full rounded-lg border border-muted-foreground/25 bg-chat-surface">
      {row?.target && open ? (
        <Button
          type="button"
          variant="ghost"
          className={cn(
            layout,
            "group h-auto rounded-[inherit] text-left whitespace-normal hover:bg-foreground/4",
          )}
          aria-label="View subagent session"
          aria-describedby={descriptionId}
          onClick={(event) => {
            event.stopPropagation();
            open(row);
          }}
        >
          {content}
          <ChevronRight
            className="size-4 text-muted-foreground group-hover:text-foreground"
            aria-hidden="true"
          />
        </Button>
      ) : (
        <div className={cn(layout, "pr-9")}>{content}</div>
      )}
      {error && (
        <AgentChatTranscriptProse className="text-sm font-medium text-destructive pr-3 pb-2.5 pl-10 @max-[20rem]:pl-9">
          {error}
        </AgentChatTranscriptProse>
      )}
    </div>
  );
}
