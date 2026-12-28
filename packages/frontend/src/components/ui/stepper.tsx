import { Check, ChevronRight } from "lucide-react";
import { type ReactElement, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";

export type StepperStep<Id extends string> = {
  id: Id;
  title: string;
  shortTitle?: string;
  description: string;
};

type StepperProps<Id extends string> = {
  steps: readonly StepperStep<Id>[];
  step: Id;
  label: string;
  fill?: boolean;
  onStepChange?: (step: Id) => void;
};

export function Stepper<Id extends string>({
  steps,
  step,
  label,
  fill = false,
  onStepChange,
}: StepperProps<Id>): ReactElement {
  const activeIndex = steps.findIndex((item) => item.id === step);
  const listRef = useRef<HTMLOListElement>(null);
  const activeStepRef = useRef<HTMLLIElement>(null);

  // A narrow window scrolls the steps, so the current step scrolls into view before the paint. Only
  // the list scrolls: scrollIntoView would also scroll the dialog around it.
  useLayoutEffect(() => {
    const list = listRef.current;
    const item = activeStepRef.current;
    if (!list || !item) return;
    const listBox = list.getBoundingClientRect();
    const itemBox = item.getBoundingClientRect();
    if (itemBox.left < listBox.left) list.scrollLeft -= listBox.left - itemBox.left;
    else if (itemBox.right > listBox.right) list.scrollLeft += itemBox.right - listBox.right;
  }, [activeIndex]);

  return (
    <ol
      ref={listRef}
      aria-label={label}
      className={cn(
        "flex items-stretch gap-1 overflow-x-auto p-1 sm:gap-3",
        fill ? "@container/steps w-full" : "mx-auto w-max max-w-full",
      )}
    >
      {steps.map((item, index) => {
        const isActive = index === activeIndex;
        const isComplete = index < activeIndex;
        const canSelect = Boolean(onStepChange && index <= activeIndex);
        const cardClassName = cn(
          "flex min-w-0 items-center gap-1.5 rounded-lg border px-2 py-2 text-left sm:min-w-44 sm:gap-3 sm:px-3 sm:py-2.5",
          fill && "flex-1 @max-[19rem]/steps:flex-col @max-[19rem]/steps:px-1.5",
          // The theme sets the colors of each step with the `--step-*` tokens. Purple marks a
          // selection, so a dark step keeps its own edge on hover.
          isActive && "border-step-current-edge bg-step-current",
          isComplete && "border-step-done-edge bg-step-done",
          !isActive && !isComplete && "border-step-idle-edge bg-step-idle",
          canSelect && "transition-colors hover:border-primary/50",
          canSelect && isActive && "dark:hover:border-step-current-edge",
          canSelect && isComplete && "dark:hover:border-step-done-edge",
        );
        const content = (
          <>
            <span
              className={cn(
                "inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold sm:size-7",
                isActive &&
                  "border-step-current-edge/(--step-mark-edge) bg-step-current-mark text-info-surface-foreground",
                isComplete &&
                  "border-step-done-edge/(--step-mark-edge) bg-step-done-mark text-success-surface-foreground",
                !isActive &&
                  !isComplete &&
                  "border-input/(--step-mark-edge) bg-step-idle-mark text-muted-foreground",
              )}
            >
              {isComplete ? <Check className="size-4" /> : index + 1}
            </span>
            <span className="min-w-0 space-y-0.5">
              <span className="block text-xs font-semibold leading-tight text-foreground sm:hidden">
                {item.shortTitle ?? item.title}
              </span>
              <span className="hidden text-sm font-semibold text-foreground sm:block">
                {item.title}
              </span>
              <span className="hidden text-xs text-muted-foreground sm:block">
                {item.description}
              </span>
            </span>
          </>
        );

        return (
          <li
            key={item.id}
            ref={isActive ? activeStepRef : undefined}
            aria-current={isActive ? "step" : undefined}
            className={cn(
              "flex items-stretch gap-1 sm:gap-3",
              fill && (index < steps.length - 1 ? "flex-[1_1_1rem] sm:flex-[1_1_2rem]" : "flex-1"),
            )}
          >
            {onStepChange ? (
              <button
                type="button"
                className={cardClassName}
                disabled={!canSelect}
                onClick={() => onStepChange(item.id)}
              >
                {content}
              </button>
            ) : (
              <div className={cardClassName}>{content}</div>
            )}
            {index < steps.length - 1 ? (
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  "size-3 shrink-0 self-center sm:size-5",
                  isComplete ? "text-success-accent" : "text-muted-foreground/40",
                )}
              />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
