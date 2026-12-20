import { CheckSquare, MessageSquarePlus } from "lucide-react";
import { useId, type ReactElement } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControlItem, SegmentedControlRoot } from "@/components/ui/segmented-control";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { QuestionOptionIcon } from "./agent-chat-question-option-icon";
import type { AgentQuestionRequest } from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  type AgentQuestionDraftEntry,
  agentQuestionTitle,
} from "@openducktor/frontend-core/sessions/pending-input/agent-session-question-draft";
import { questionOptionDescription } from "@openducktor/frontend-core/sessions/pending-input/pending-input-labels";

type QuestionTabProps = {
  question: AgentQuestionRequest["questions"][number];
  questionIndex: number;
  entry: AgentQuestionDraftEntry | undefined;
  disabled: boolean;
  onSelectOption: (optionValue: string) => void;
  onToggleFreeText: () => void;
  onChangeFreeText: (value: string) => void;
};

export const QuestionTab = ({
  question,
  questionIndex,
  entry,
  disabled,
  onSelectOption,
  onToggleFreeText,
  onChangeFreeText,
}: QuestionTabProps): ReactElement => {
  const answerId = useId();
  const selectedOptionValues = new Set(entry?.selectedOptionValues ?? []);

  return (
    <div className="space-y-2 wrap-anywhere">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            {agentQuestionTitle(question, questionIndex)}
          </p>
          <p className="text-[13px] font-medium text-foreground">{question.question}</p>
        </div>
        {question.required === false ? (
          <p className="text-xs text-muted-foreground">Optional question</p>
        ) : null}
        {question.multiple ? (
          <p className="inline-flex items-center gap-1 rounded-full border border-input bg-secondary px-1.5 py-0 text-[10px] font-semibold text-foreground">
            <CheckSquare className="size-3" />
            Select all that apply
          </p>
        ) : null}
      </div>

      {question.options.length > 0 ? (
        <div className="space-y-1">
          {question.options.map((option) => {
            const isSelected = selectedOptionValues.has(option.value ?? option.label);
            const description = questionOptionDescription(option.label, option.description);
            return (
              <button
                key={`option:${questionIndex}:${option.value ?? option.label}`}
                type="button"
                aria-pressed={isSelected}
                disabled={disabled}
                className={cn(
                  "flex min-h-10 w-full items-center rounded-md border px-2 py-1 text-left",
                  isSelected
                    ? "border-muted-foreground bg-secondary text-foreground"
                    : "border-border bg-card text-foreground hover:border-input hover:bg-accent",
                  disabled && "cursor-not-allowed opacity-70",
                )}
                onClick={() => onSelectOption(option.value ?? option.label)}
              >
                <div className="flex flex-1 items-start gap-1.5">
                  <span className="inline-flex size-4 shrink-0 items-center justify-center pt-0.5">
                    <QuestionOptionIcon
                      multiple={Boolean(question.multiple)}
                      selected={isSelected}
                    />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[12px] font-medium leading-4">{option.label}</span>
                    {description ? (
                      <span className="block text-[10px] leading-4 text-muted-foreground">
                        {description}
                      </span>
                    ) : null}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      ) : null}

      {question.options.length > 0 && question.custom !== false ? (
        <SegmentedControlRoot
          size="sm"
          className="h-auto bg-transparent p-0"
          aria-label="Answer mode"
        >
          <SegmentedControlItem
            active={Boolean(entry?.useFreeText)}
            grow="hug"
            size="xs"
            inactiveClassName="bg-card text-foreground hover:bg-accent"
            className={cn(
              "gap-1 border px-2 transition-none",
              entry?.useFreeText ? "border-transparent" : "border-input",
            )}
            disabled={disabled}
            onClick={onToggleFreeText}
          >
            <MessageSquarePlus className="size-3.5" />
            Other answer
          </SegmentedControlItem>
        </SegmentedControlRoot>
      ) : null}

      {question.options.length === 0 || entry?.useFreeText ? (
        <div className="space-y-1">
          <Label htmlFor={answerId} className="text-[11px] font-normal text-muted-foreground">
            Free text answer
          </Label>
          {question.secret ? (
            // A secret answer, such as a password, is masked while the user types it.
            <Input
              id={answerId}
              type="password"
              autoComplete="off"
              value={entry?.freeText ?? ""}
              disabled={disabled}
              className="bg-card text-sm"
              placeholder="Write your answer..."
              onChange={(event) => onChangeFreeText(event.currentTarget.value)}
            />
          ) : (
            <Textarea
              id={answerId}
              value={entry?.freeText ?? ""}
              disabled={disabled}
              className="min-h-16 bg-card text-sm"
              placeholder="Write your answer..."
              onChange={(event) => onChangeFreeText(event.currentTarget.value)}
            />
          )}
        </div>
      ) : null}
    </div>
  );
};
