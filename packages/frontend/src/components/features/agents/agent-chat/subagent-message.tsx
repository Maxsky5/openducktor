import { SubagentAction } from "./subagent-run";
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
import { ChevronRight, Cpu } from "lucide-react";
import { use, useId, type ReactElement } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { Button } from "@/components/ui/button";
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
  cancelled: "bg-cancelled-muted",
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
) {
  const profiles = useHostRuntimeProfiles();
  if (!runtime) return null;
  const { runtimeKind, runtimeProfileId } = runtime;
  const { runtimeLabel, ariaLabel } = resolveSessionProfileBadge({
    runtimeKind,
    runtimeProfileId,
    profiles,
  });
  return { kind: runtimeKind, label: runtimeLabel, ariaLabel };
}

function SubagentIcon({
  state,
  runtimeKind,
  label,
}: {
  state: SubagentMeta["status"] | "waiting";
  runtimeKind: AgentSessionTranscriptTarget["runtimeKind"] | undefined;
  label: string | undefined;
}): ReactElement {
  return (
    <span
      className="relative inline-flex size-5 shrink-0"
      role="img"
      aria-label={label ?? "Subagent"}
    >
      {runtimeKind ? (
        <AgentRuntimeIcon runtimeKind={runtimeKind} className="size-5" />
      ) : (
        <Cpu className="size-5 text-foreground" aria-hidden="true" />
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
    <span className="flex shrink-0 flex-col items-end gap-0.5 whitespace-nowrap tabular-nums">
      {duration && (
        <span className="text-[13px] leading-5 font-medium text-foreground">{duration}</span>
      )}
      {timeLabel && <span className="text-xs font-normal text-muted-foreground">{timeLabel}</span>}
    </span>
  );
}

function detailClass(meta: SubagentMeta, state: SubagentMeta["status"] | "waiting"): string {
  const run = meta.managed?.run;
  return cn(
    "mt-0.5",
    run?.problem || run?.pendingInput.length ? "line-clamp-4 wrap-anywhere" : "block truncate",
    "text-xs font-normal",
    state === "error" ? "text-destructive" : "text-muted-foreground",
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
  const badge = useSubagentBadge(meta.managed?.run?.model ?? runtime);
  const row = runtime ? nativeRow(meta, runtime) : null;
  const descriptionId = useId();
  const agent = subagentDisplayName(meta);
  const task = readSubagentSummary(meta) ?? agent;
  const { waiting, label: status } = subagentActivity(meta, pendingCount);
  const state = waiting ? "waiting" : meta.status;
  const detail = subagentCardDetail(meta, pendingCount);
  const content = (
    <span id={descriptionId} className="flex min-w-0 flex-1 items-center gap-3 @max-[20rem]:gap-2">
      <SubagentIcon state={state} runtimeKind={badge?.kind} label={badge?.ariaLabel} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">{task}</span>
        <span className="sr-only">
          {[task !== agent && agent, meta.executionMode, detail !== status && status]
            .filter(Boolean)
            .join(", ")}
        </span>
        <span className={detailClass(meta, state)}>{detail}</span>
      </span>
      <SubagentTiming meta={meta} timeLabel={timeLabel} />
    </span>
  );
  const layout = "flex w-full items-center gap-2 px-3 py-2.5";
  return (
    <SubagentPreview
      meta={meta}
      task={task}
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
        <div
          tabIndex={meta.managed ? 0 : undefined}
          className={cn(layout, "pr-9 rounded-lg focus-visible:ring-2 focus-visible:ring-ring")}
        >
          {content}
        </div>
      )}
      {meta.managed?.run && meta.managed.controls && (
        <SubagentAction scope={meta.managed.controls} run={meta.managed.run} />
      )}
    </SubagentPreview>
  );
}
