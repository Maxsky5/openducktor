import type { KanbanTaskCardView } from "@openducktor/contracts";
import { ShortcutText } from "@/features/shortcuts/shortcut-controls";
import type { ReactElement } from "react";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { TASK_CARD_VIEW_OPTIONS } from "@openducktor/frontend-core/tasks/board/task-card-view-options";
import { TASK_CARD_VIEW_ICONS } from "./task-card-view-options";

type TaskCardViewControlProps = {
  value: KanbanTaskCardView | null;
  disabled?: boolean;
  /** `md` fits a form row. `sm` fits a page header toolbar. */
  size?: "sm" | "md";
  "aria-labelledby"?: string;
  onValueChange: (value: KanbanTaskCardView) => void;
};

export function TaskCardViewControl({
  value,
  disabled = false,
  size = "md",
  "aria-labelledby": ariaLabelledBy,
  onValueChange,
}: TaskCardViewControlProps): ReactElement {
  const isUnavailable = disabled || value === null;
  const classes = SIZE_CLASSES[size];

  return (
    <TooltipProvider>
      <ToggleTabs
        aria-label={ariaLabelledBy ? undefined : "Task card view"}
        aria-labelledby={ariaLabelledBy}
        aria-disabled={isUnavailable}
        value={value ?? ""}
        className={classes.group}
        onValueChange={(nextValue) => {
          if (isUnavailable) {
            return;
          }
          const option = TASK_CARD_VIEW_OPTIONS.find((candidate) => candidate.value === nextValue);
          if (option && option.value !== value) {
            onValueChange(option.value);
          }
        }}
      >
        {TASK_CARD_VIEW_OPTIONS.map((option) => {
          const Icon = TASK_CARD_VIEW_ICONS[option.value];
          return (
            <Tooltip key={option.value}>
              <TooltipTrigger asChild>
                <span className="inline-flex">
                  <ToggleTabsItem
                    value={option.value}
                    aria-label={option.label}
                    aria-disabled={isUnavailable}
                    className={classes.item}
                  >
                    <Icon aria-hidden="true" />
                  </ToggleTabsItem>
                </span>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                <ShortcutText id={`task-cards:${option.value}`} available={!isUnavailable}>
                  {option.label}
                </ShortcutText>
              </TooltipContent>
            </Tooltip>
          );
        })}
      </ToggleTabs>
    </TooltipProvider>
  );
}

/** The icon items are square. `md` has the height of the other segmented controls of a form. */
const SIZE_CLASSES = {
  sm: { group: "h-8", item: "size-6 px-0 [&_svg]:size-3.5" },
  md: { group: "h-9", item: "size-7 px-0 [&_svg]:size-4" },
} as const;
