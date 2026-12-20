import type { SubagentChat } from "@openducktor/frontend-core/queries/subagents";
import { runStatus } from "@openducktor/frontend-core/sessions/session-view/subagent-run-details";
import { subagentControls } from "@openducktor/frontend-core/sessions/session-view/use-subagent-action";
import { useChildRuns } from "@openducktor/frontend-core/sessions/session-view/use-child-runs";
import { ListChecks } from "lucide-react";
import {
  SubagentAction,
  SubagentRunDetails,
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
        className="max-h-[min(70vh,var(--radix-popover-content-available-height))] w-[28rem] max-w-[calc(100vw-2rem)] divide-y divide-border overflow-y-auto p-0"
      >
        <RunList chat={chat} />
      </PopoverContent>
    </Popover>
  );
}

function RunList({ chat }: { chat: SubagentChat }) {
  const { scope, details, modelScope } = useChildRuns(chat);
  if (!details.length)
    return (
      <p role="status" className="p-3 text-sm text-muted-foreground">
        Run history unavailable. Check the messages in this session.
      </p>
    );
  return details.map(({ run, number, prompt }) => {
    const controls = chat.readOnly ? null : subagentControls(scope, run);
    return (
      <section key={run.runId} aria-label={`Run ${number}`}>
        <SubagentRunDetails
          run={run}
          modelScope={modelScope}
          prompt={prompt}
          status={`Run ${number} · ${runStatus(run)}`}
        />
        {controls && <SubagentAction controls={controls} />}
      </section>
    );
  });
}
