import type { ReactElement } from "react";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { pendingInputIdentity } from "@openducktor/frontend-core/lib/pending-input-identity";
import type { AgentQuestionRequest } from "@openducktor/frontend-core/types/agent-orchestrator";
import { QuestionFeedback, QuestionSubmitFooter } from "./agent-session-question-submit-footer";
import { QuestionSummaryTab } from "./agent-session-question-summary-tab";
import { QuestionTabs } from "./agent-session-question-tabs";
import { QuestionTab } from "./agent-session-question-tab";
import { useQuestionDraft } from "@openducktor/frontend-core/sessions/pending-input/use-agent-session-question-draft";
import { RequestCardHeader } from "./request-card-header";
import { questionAnsweredStatus } from "@openducktor/frontend-core/sessions/pending-input/pending-input-labels";
import { useRequestCardCollapse } from "./use-request-card-collapse";

type AgentSessionQuestionCardProps = {
  request: AgentQuestionRequest;
  collapseResetKey?: string;
  disabled?: boolean;
  isSubmitting?: boolean;
  onSubmit: (requestId: string, answers: string[][]) => Promise<void>;
};

export function AgentSessionQuestionCard({
  request,
  collapseResetKey = "",
  disabled = false,
  isSubmitting = false,
  onSubmit,
}: AgentSessionQuestionCardProps): ReactElement | null {
  const { isExpanded, onExpandedChange, contentRef, triggerRef } =
    useRequestCardCollapse(collapseResetKey);
  const {
    activeTabId,
    setActiveTabId,
    submitError,
    clearSubmitError,
    setSubmitError,
    normalizedDraft,
    answeredCount,
    requiredCount,
    isComplete,
    hasMultipleQuestions,
    isSummaryTab,
    activeQuestion,
    activeQuestionIndex,
    activeEntry,
    selectOption,
    toggleFreeText,
    updateFreeText,
    resetDraft,
    buildAnswers,
  } = useQuestionDraft({ request });

  if (request.questions.length === 0) {
    return null;
  }

  const firstQuestion = request.questions[0];
  const description = firstQuestion?.header.trim() || firstQuestion?.question;
  const nextQuestionIndex =
    hasMultipleQuestions &&
    activeQuestionIndex >= 0 &&
    activeQuestionIndex + 1 < request.questions.length
      ? activeQuestionIndex + 1
      : null;

  let panel: ReactElement | null = null;
  if (request.unsupportedReason) {
    panel = (
      <p role="alert" className="text-sm text-destructive">
        {request.unsupportedReason}
      </p>
    );
  } else if (isSummaryTab) {
    panel = (
      <QuestionSummaryTab
        request={request}
        draft={normalizedDraft}
        onSelectQuestion={(index) => setActiveTabId(String(index))}
      />
    );
  } else if (activeQuestion) {
    panel = (
      <QuestionTab
        question={activeQuestion}
        questionIndex={activeQuestionIndex}
        entry={activeEntry}
        disabled={disabled || isSubmitting}
        onSelectOption={(optionValue) => selectOption(activeQuestionIndex, optionValue)}
        onToggleFreeText={() => toggleFreeText(activeQuestionIndex)}
        onChangeFreeText={(value) => updateFreeText(activeQuestionIndex, value)}
      />
    );
  }

  return (
    <Collapsible open={isExpanded} onOpenChange={onExpandedChange} asChild>
      <section
        className="@container/question flex max-h-[max(18rem,calc(100cqh-5rem))] flex-col rounded-xl border border-input bg-card shadow-sm"
        data-notification-attention-kind="question"
        data-notification-attention-id={pendingInputIdentity(request)}
        tabIndex={-1}
      >
        <RequestCardHeader
          kind="question"
          description={description}
          isSubagent={request.source?.kind === "subagent"}
          status={questionAnsweredStatus(answeredCount, requiredCount)}
          isExpanded={isExpanded}
          triggerRef={triggerRef}
        />

        <CollapsibleContent
          forceMount
          ref={contentRef}
          hidden={!isExpanded}
          style={{ display: isExpanded ? undefined : "none" }}
          className="flex min-h-0 flex-col gap-2 border-t border-input p-2.5"
        >
          <div className="-m-1 min-h-0 overflow-y-auto scroll-py-1 p-1">
            {hasMultipleQuestions ? (
              <QuestionTabs
                request={request}
                draft={normalizedDraft}
                activeTabId={activeTabId}
                onSelectTab={setActiveTabId}
              >
                {panel}
              </QuestionTabs>
            ) : (
              panel
            )}
          </div>
          <QuestionSubmitFooter
            disabled={disabled}
            isSubmitting={isSubmitting}
            isComplete={isComplete}
            canCancel={request.canCancel}
            onCancel={() => {
              clearSubmitError();
              void onSubmit(request.requestId, []).catch((error) =>
                setSubmitError(
                  error instanceof Error ? error.message : "Failed to cancel the form.",
                ),
              );
            }}
            onReset={resetDraft}
            onNext={
              nextQuestionIndex === null
                ? undefined
                : () => setActiveTabId(String(nextQuestionIndex))
            }
            onSubmit={() => {
              clearSubmitError();
              const answers = buildAnswers();
              void onSubmit(request.requestId, answers).catch((error) => {
                const description =
                  error instanceof Error && error.message.trim().length > 0
                    ? error.message
                    : "Failed to submit answers.";
                setSubmitError(description);
              });
            }}
          />
        </CollapsibleContent>
        <QuestionFeedback submitError={submitError} isSubmitting={isSubmitting} />
      </section>
    </Collapsible>
  );
}
