import { CheckCircle2, Circle, ListChecks } from "lucide-react";
import { type ReactElement, type ReactNode, useLayoutEffect, useRef } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { AgentQuestionRequest } from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  type AgentQuestionDraftEntry,
  agentQuestionTitle,
  isAgentQuestionAnswered,
} from "@openducktor/frontend-core/sessions/pending-input/agent-session-question-draft";
import { buildQuestionContentEntries } from "@openducktor/frontend-core/sessions/pending-input/agent-session-question-keys";
import { QUESTION_SUMMARY_TAB_ID } from "@openducktor/frontend-core/sessions/pending-input/use-agent-session-question-draft";

type QuestionTabsProps = {
  request: AgentQuestionRequest;
  draft: AgentQuestionDraftEntry[];
  activeTabId: string;
  onSelectTab: (tabId: string) => void;
  children: ReactNode;
};

const tabClassName = "h-7 max-w-full flex-none gap-1 border-input bg-card text-[11px]";

export function QuestionTabs({
  request,
  draft,
  activeTabId,
  onSelectTab,
  children,
}: QuestionTabsProps): ReactElement {
  const tabs = useRef<HTMLDivElement>(null);
  const previous = useRef(activeTabId);
  useLayoutEffect(() => {
    // A single choice advances automatically and removes the focused option.
    if (previous.current === activeTabId) return;
    previous.current = activeTabId;
    tabs.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
  }, [activeTabId]);

  return (
    <Tabs value={activeTabId} onValueChange={onSelectTab}>
      <TabsList
        ref={tabs}
        variant="segmented"
        className="h-auto w-full flex-wrap justify-start bg-transparent p-0"
        aria-label="Questions"
      >
        {buildQuestionContentEntries(request.questions).map(({ question, contentKey }, index) => {
          const answered = isAgentQuestionAnswered(question, draft[index]);
          return (
            <TabsTrigger key={contentKey} value={String(index)} className={tabClassName}>
              {answered ? (
                <CheckCircle2 className="size-3.5 shrink-0 text-success-accent" />
              ) : (
                <Circle className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate">{agentQuestionTitle(question, index)}</span>
            </TabsTrigger>
          );
        })}
        <TabsTrigger value={QUESTION_SUMMARY_TAB_ID} className={tabClassName}>
          <ListChecks className="size-3.5" />
          Summary
        </TabsTrigger>
      </TabsList>
      <TabsContent value={activeTabId} tabIndex={-1}>
        {children}
      </TabsContent>
    </Tabs>
  );
}
