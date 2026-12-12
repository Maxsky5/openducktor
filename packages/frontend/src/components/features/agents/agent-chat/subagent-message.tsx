import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  isSubagentWaitingForInput,
  readSubagentDurationMs,
  readSubagentError,
  readSubagentSummary,
  SUBAGENT_WAITING_FOR_INPUT_LABEL,
  subagentDisplayName,
  subagentStatusLabel,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import {
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CirclePause,
  CircleSlash,
  CircleX,
  Cpu,
  LoaderCircle,
} from "lucide-react";
import { use, useId, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import {
  ChildRuntimeIcon,
  nativeRow,
  OpenSubagentContext,
} from "@/features/session-panels/session-child-rows";
import { cn } from "@/lib/utils";
import { ToolMessageTiming } from "./agent-chat-tool-message-timing";
import { AgentChatTranscriptProse } from "./agent-chat-transcript-prose";

const states = {
  pending: { icon: CircleDashed, color: "text-muted-foreground" },
  running: { icon: LoaderCircle, color: "text-info-muted" },
  waiting: { icon: CirclePause, color: "text-warning-muted" },
  completed: { icon: CircleCheck, color: "text-success-muted" },
  cancelled: { icon: CircleSlash, color: "text-cancelled-muted" },
  error: { icon: CircleX, color: "text-destructive-muted" },
};

type SubagentMessageProps = {
  meta: SubagentMeta;
  parentSession: AgentSessionTranscriptTarget | null;
  timeLabel: string;
  pendingCount: number;
};

function SubagentStatus({
  meta,
  timeLabel,
  pendingCount,
}: Pick<SubagentMessageProps, "meta" | "timeLabel" | "pendingCount">) {
  const waiting = isSubagentWaitingForInput(meta, pendingCount);
  const state = waiting ? "waiting" : meta.status;
  const { icon: StatusIcon, color } = states[state];
  const durationMs = readSubagentDurationMs(meta);
  const status = waiting ? SUBAGENT_WAITING_FOR_INPUT_LABEL : subagentStatusLabel(meta.status);
  return (
    <span className="ml-auto flex shrink-0 flex-col items-end gap-0.5">
      <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", color)}>
        <StatusIcon
          aria-hidden="true"
          className={cn("size-3.5", state === "running" && "motion-safe:animate-spin")}
        />
        {status}
      </span>
      {(durationMs !== null || timeLabel) && (
        <ToolMessageTiming
          activity={null}
          durationMs={durationMs}
          timeLabel={timeLabel}
          className="font-normal tabular-nums text-muted-foreground"
        />
      )}
    </span>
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
  const icon = runtime ? (
    <ChildRuntimeIcon runtime={runtime} />
  ) : (
    <Cpu className="size-3.5" aria-hidden="true" />
  );
  const content = (
    <span id={descriptionId} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
      <span className="min-w-0 flex-1 basis-32">
        <span className="flex items-center gap-1.5">
          {!details && icon}
          <span className="min-w-0 line-clamp-2 whitespace-pre-wrap break-words text-sm font-medium text-foreground">
            {task}
          </span>
        </span>
        {details && (
          <span className="mt-0.5 flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
            {icon}
            <span className="truncate">{details}</span>
          </span>
        )}
      </span>
      <SubagentStatus meta={meta} timeLabel={timeLabel} pendingCount={pendingCount} />
    </span>
  );

  const layout = "flex w-full items-center gap-2 px-3 py-2.5";
  return (
    <div className="w-full rounded-lg bg-card">
      {row?.target && open ? (
        <Button
          type="button"
          variant="ghost"
          className={cn(layout, "group h-auto rounded-lg text-left whitespace-normal")}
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
        <AgentChatTranscriptProse className="text-sm font-medium text-destructive px-3 pb-2.5">
          {error}
        </AgentChatTranscriptProse>
      )}
    </div>
  );
}
