import type { AgentModelCatalog } from "@openducktor/core";
import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import {
  subagentActivity,
  readSubagentSummary,
  subagentCardDetail,
  subagentDisplayName,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { useSubagentDuration } from "@openducktor/frontend-core/sessions/session-view/use-subagent-duration";
import { Cpu } from "lucide-react";
import { use, useId, type ReactElement } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { RunningStatusDot } from "@/components/ui/running-status-dot";
import {
  childState,
  nativeRow,
  OpenSubagentContext,
  subagentClock,
} from "@/features/session-panels/session-child-rows";
import { cn } from "@/lib/utils";
import { SubagentPreview } from "./subagent-preview";

const dotClasses = {
  pending: "bg-status-read",
  waiting: childState.waiting_for_input.dot,
  completed: childState.done.dot,
  cancelled: childState.cancelled.dot,
  error: childState.failed.dot,
};

type SubagentMessageProps = {
  meta: SubagentMeta;
  modelCatalog?: AgentModelCatalog | null;
  parentSession: AgentSessionTranscriptTarget | null;
  timeLabel: string;
  pendingCount: number;
};

function SubagentStatusDot({ state }: { state: SubagentMeta["status"] | "waiting" }): ReactElement {
  return (
    <span aria-hidden="true" className="inline-flex size-2 shrink-0 items-center justify-center">
      {state === "running" ? (
        <span className="inline-flex scale-80">
          <RunningStatusDot />
        </span>
      ) : (
        <span className={cn("size-full rounded-full", dotClasses[state])} />
      )}
    </span>
  );
}

function useSubagentBadge(
  runtime: Pick<AgentSessionTranscriptTarget, "runtimeKind" | "runtimeProfileId"> | null,
  runnerId: string | undefined,
) {
  const profiles = useHostRuntimeProfiles(runnerId);
  if (!runtime) return null;
  const { runtimeKind, runtimeProfileId } = runtime;
  const { runtimeLabel, ariaLabel } = resolveSessionProfileBadge({
    runtimeKind,
    runtimeProfileId,
    profiles,
  });
  return { kind: runtimeKind, label: runtimeLabel, ariaLabel };
}

export function SubagentIcon({
  state,
  runtimeKind,
  label,
}: {
  state: SubagentMeta["status"] | "waiting";
  runtimeKind: AgentSessionTranscriptTarget["runtimeKind"] | undefined;
  label?: string | undefined;
}): ReactElement {
  return (
    <span
      className="relative inline-flex size-4 shrink-0"
      role="img"
      aria-label={label ?? "Subagent"}
    >
      {runtimeKind ? (
        <AgentRuntimeIcon runtimeKind={runtimeKind} className="size-4" />
      ) : (
        <Cpu className="size-4 text-foreground" aria-hidden="true" />
      )}
      <span className="absolute -top-1 -right-1 inline-flex rounded-full bg-chat-surface ring-2 ring-chat-surface">
        <SubagentStatusDot state={state} />
      </span>
    </span>
  );
}

function SubagentTiming({
  meta,
  timeLabel,
}: Pick<SubagentMessageProps, "meta" | "timeLabel">): ReactElement | null {
  const duration = useSubagentDuration(meta, subagentClock);
  if (!duration && !timeLabel) return null;
  return (
    <span className="flex shrink-0 flex-col items-end gap-0.5 text-xs leading-4 whitespace-nowrap tabular-nums @max-[18rem]:col-span-full @max-[18rem]:flex-row @max-[18rem]:flex-wrap @max-[18rem]:justify-end @max-[18rem]:gap-x-2 @min-[32rem]:flex-row @min-[32rem]:items-center @min-[32rem]:gap-3">
      {duration && <span className="font-medium text-foreground">{duration}</span>}
      {timeLabel && (
        <span className="text-[11px] font-normal text-muted-foreground">{timeLabel}</span>
      )}
    </span>
  );
}

function CardSummary({
  meta,
  task,
  detail,
  status,
  waiting,
}: {
  meta: SubagentMeta;
  task: string;
  detail: string;
  status: string;
  waiting: boolean;
}) {
  const agent = subagentDisplayName(meta);
  const needsAttention =
    meta.status === "error" ||
    waiting ||
    !!meta.managed?.run?.problem ||
    !!meta.managed?.run?.pendingInput.length;

  return (
    <span
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-0.5",
        !needsAttention && "@min-[32rem]:flex-row @min-[32rem]:items-baseline @min-[32rem]:gap-2.5",
      )}
    >
      <span
        className={cn(
          "truncate text-[13px] leading-4 font-medium text-foreground",
          !needsAttention && "@min-[32rem]:max-w-[calc(100%-7rem)] @min-[32rem]:shrink-0",
        )}
      >
        {task}
      </span>
      <span className="sr-only">
        {[task !== agent && agent, meta.executionMode, detail !== status && status]
          .filter(Boolean)
          .join(", ")}
      </span>
      <span
        className={cn(
          "min-w-0 text-xs leading-4 font-normal",
          needsAttention ? "line-clamp-2 wrap-anywhere" : "truncate",
          meta.status === "error" ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {detail}
      </span>
    </span>
  );
}

export function SubagentMessage({
  meta,
  modelCatalog = null,
  parentSession,
  timeLabel,
  pendingCount,
}: SubagentMessageProps): ReactElement {
  const open = use(OpenSubagentContext);
  const runtime = meta.sourceSession ?? parentSession;
  const badge = useSubagentBadge(meta.managed?.run?.model ?? runtime, runtime?.runnerId);
  const row = runtime ? nativeRow(meta, runtime) : null;
  const descriptionId = useId();
  const task = readSubagentSummary(meta) ?? subagentDisplayName(meta);
  const { waiting, label: status } = subagentActivity(meta, pendingCount);
  const state = waiting ? "waiting" : meta.status;
  const detail = subagentCardDetail(meta, pendingCount);
  const content = (
    <span
      id={descriptionId}
      className="flex min-w-0 flex-1 items-center gap-2.5 @max-[18rem]:grid @max-[18rem]:grid-cols-[auto_minmax(0,1fr)] @max-[18rem]:gap-y-0.5"
    >
      <SubagentIcon state={state} runtimeKind={badge?.kind} label={badge?.ariaLabel} />
      <CardSummary meta={meta} task={task} detail={detail} status={status} waiting={waiting} />
      <SubagentTiming meta={meta} timeLabel={timeLabel} />
    </span>
  );
  return (
    <SubagentPreview
      meta={meta}
      task={task}
      descriptionId={descriptionId}
      openSession={row?.target && open ? () => open(row) : null}
      target={row?.target ?? null}
      modelCatalog={modelCatalog}
      runtime={badge}
      status={
        <>
          <SubagentStatusDot state={state} />
          {status}
        </>
      }
    >
      {content}
    </SubagentPreview>
  );
}
