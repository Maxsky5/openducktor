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
import { AgentChatTranscriptProse } from "./agent-chat-transcript-prose";

const states = {
  pending: { icon: CircleDashed, color: "text-muted-foreground" },
  running: { icon: LoaderCircle, color: "text-info-accent motion-safe:animate-spin" },
  waiting: { icon: CirclePause, color: "text-warning-accent" },
  completed: { icon: CircleCheck, color: "text-success-accent" },
  cancelled: { icon: CircleSlash, color: "text-cancelled-accent" },
  error: { icon: CircleX, color: "text-destructive-accent" },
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
  const { icon: StatusIcon, color } = states[waiting ? "waiting" : meta.status];
  const durationMs = readSubagentDurationMs(meta);
  const status = waiting ? SUBAGENT_WAITING_FOR_INPUT_LABEL : subagentStatusLabel(meta.status);
  const timing = durationMs === null ? timeLabel : formatAgentDuration(durationMs);
  const completedIn = meta.status === "completed" && durationMs !== null;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-normal tabular-nums text-muted-foreground">
      <StatusIcon aria-hidden="true" className={cn("size-3.5 shrink-0", color)} />
      <span>
        {status}
        {timing && (
          <span className="whitespace-nowrap">
            {completedIn ? " in " : " · "}
            {timing}
          </span>
        )}
      </span>
      {durationMs !== null && timeLabel && <span className="sr-only">{timeLabel}</span>}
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
  const content = (
    <span id={descriptionId} className="flex min-w-0 flex-1 items-center gap-3">
      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-muted">
        {runtime ? (
          <ChildRuntimeIcon runtime={runtime} />
        ) : (
          <Cpu className="size-3.5" aria-hidden="true" />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col items-start gap-1 @sm:flex-row @sm:items-center @sm:gap-4">
        <span className="min-w-0 max-w-full @sm:flex-1">
          <span className="line-clamp-2 whitespace-pre-wrap break-words text-sm font-medium text-foreground">
            {task}
          </span>
          {details && (
            <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground">
              {details}
            </span>
          )}
        </span>
        <SubagentStatus meta={meta} timeLabel={timeLabel} pendingCount={pendingCount} />
      </span>
    </span>
  );

  const layout = "flex w-full items-center gap-3 px-3 py-2.5";
  return (
    <div className="rounded-lg bg-card">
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
        <div className={layout}>{content}</div>
      )}
      {error && (
        <AgentChatTranscriptProse className="text-sm font-medium text-destructive pr-3 pb-2.5 pl-14">
          {error}
        </AgentChatTranscriptProse>
      )}
    </div>
  );
}
