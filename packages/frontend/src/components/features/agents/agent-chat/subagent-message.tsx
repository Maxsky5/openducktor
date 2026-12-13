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
import { formatAgentDuration } from "@openducktor/frontend-core/sessions/transcript/format-agent-duration";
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

const states = {
  pending: { color: "text-muted-foreground", mark: <Clock className="size-3.5" /> },
  running: {
    color: "text-info-muted",
    mark: (
      <span className="inline-flex scale-150">
        <ToolRunningBars />
      </span>
    ),
  },
  waiting: { color: "text-warning-muted", mark: <CirclePause className="size-4" /> },
  completed: { color: "text-success-muted", mark: <Check className="size-3.5" strokeWidth={3} /> },
  cancelled: { color: "text-cancelled-muted", mark: <CircleSlash className="size-3.5" /> },
  error: { color: "text-destructive", mark: <CircleAlert className="size-3.5" /> },
};

type SubagentMessageProps = {
  meta: SubagentMeta;
  parentSession: AgentSessionTranscriptTarget | null;
  timeLabel: string;
  pendingCount: number;
};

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
  const waiting = isSubagentWaitingForInput(meta, pendingCount);
  const { color, mark } = states[waiting ? "waiting" : meta.status];
  const status = waiting ? SUBAGENT_WAITING_FOR_INPUT_LABEL : subagentStatusLabel(meta.status);
  const durationMs = readSubagentDurationMs(meta);
  const content = (
    <span id={descriptionId} className="flex min-w-0 flex-1 items-center gap-2.5">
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
      <span className="flex shrink-0 flex-col items-end gap-0.5 whitespace-nowrap tabular-nums">
        <span className="inline-flex h-5 items-center gap-1 text-xs font-semibold text-[color:color-mix(in_srgb,currentColor_82%,var(--foreground))]">
          {mark}
          <span className="sr-only">{status}</span>
          {durationMs !== null && <span>{formatAgentDuration(durationMs)}</span>}
        </span>
        {timeLabel && (
          <span className="text-[11px] font-normal text-muted-foreground">{timeLabel}</span>
        )}
      </span>
    </span>
  );

  const layout = "flex w-full items-center gap-2 px-3 py-2.5";
  return (
    <div
      className={cn(
        "w-full rounded-lg border border-muted-foreground/30 bg-chat-surface bg-linear-to-l from-current/10 to-transparent to-45% shadow-chat",
        color,
      )}
    >
      {row?.target && open ? (
        <Button
          type="button"
          variant="ghost"
          className={cn(
            layout,
            "group h-auto rounded-[inherit] text-left text-inherit whitespace-normal hover:bg-foreground/4",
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
        <AgentChatTranscriptProse className="text-sm font-medium text-destructive pr-3 pb-2.5 pl-10">
          {error}
        </AgentChatTranscriptProse>
      )}
    </div>
  );
}
