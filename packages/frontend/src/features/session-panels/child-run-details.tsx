import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import type { SubagentChat } from "@openducktor/frontend-core/queries/subagents";
import {
  runOutcome,
  runStatus,
} from "@openducktor/frontend-core/sessions/session-view/subagent-run-details";
import { useChildRuns } from "@openducktor/frontend-core/sessions/session-view/use-child-runs";
import { ListChecks } from "lucide-react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import {
  SessionFact,
  SessionPreviewDetails,
} from "@/components/features/agents/agent-chat/session-preview-popover";
import {
  SubagentAction,
  SubagentFacts,
} from "@/components/features/agents/agent-chat/subagent-run";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";

export function ChildRunDetails({ chat }: { chat: SubagentChat }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="xs">
          <ListChecks aria-hidden />
          Run details
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Run details"
        tabIndex={-1}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
        }}
        className="max-h-[min(70vh,var(--radix-popover-content-available-height))] w-96 max-w-[calc(100vw-2rem)] divide-y divide-border overflow-y-auto p-0"
      >
        <RunList chat={chat} />
      </PopoverContent>
    </Popover>
  );
}

function RunList({ chat }: { chat: SubagentChat }) {
  const { scope, details } = useChildRuns(chat);
  if (!details.length)
    return (
      <p role="status" className="p-3 text-sm text-muted-foreground">
        Run history unavailable. Check the messages in this session.
      </p>
    );
  return details.map(({ run, number, prompt }) => {
    const outcome = runOutcome(run);
    return (
      <section key={run.runId} aria-label={`Run ${number}`}>
        <SessionPreviewDetails
          kind="subagent"
          title={run.title}
          icon={<AgentRuntimeIcon runtimeKind={run.model.runtimeKind} className="size-4" />}
          subtitle={`Run ${number} · ${runStatus(run)}`}
        >
          <SessionFact label="Harness">
            {RUNTIME_DESCRIPTORS_BY_KIND[run.model.runtimeKind].label}
          </SessionFact>
          <SubagentFacts run={run} prompt={prompt} />
          {outcome && (
            <SessionFact label="Outcome">
              <span className="wrap-anywhere whitespace-pre-wrap select-text">{outcome}</span>
            </SessionFact>
          )}
        </SessionPreviewDetails>
        {!chat.readOnly && <SubagentAction run={run} scope={scope} />}
      </section>
    );
  });
}
