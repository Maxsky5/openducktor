import { GitBranch as GitBranchIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { cn } from "@/lib/utils";

type BranchSelectorProps = {
  value: string;
  options: ComboboxOption[];
  onValueChange: (branchName: string) => void;
  disabled?: boolean;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  className?: string;
  popoverClassName?: string;
  triggerClassName?: string;
  triggerAriaLabelledBy?: string;
  triggerAriaDescribedBy?: string;
  wrapOptionLabels?: boolean;
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  footer?: ReactNode;
};

export function BranchSelector({
  value,
  options,
  onValueChange,
  disabled = false,
  placeholder = "Select a branch",
  searchPlaceholder = "Search branches…",
  emptyText = "No branch found.",
  className,
  popoverClassName,
  triggerClassName,
  triggerAriaLabelledBy,
  triggerAriaDescribedBy,
  wrapOptionLabels = true,
  trigger,
  open,
  onOpenChange,
  footer,
}: BranchSelectorProps) {
  return (
    <div className={cn("relative", className)}>
      {trigger ? null : (
        <GitBranchIcon className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      )}
      <Combobox
        value={value}
        options={options}
        disabled={disabled}
        placeholder={placeholder}
        searchPlaceholder={searchPlaceholder}
        emptyText={emptyText}
        wrapOptionLabels={wrapOptionLabels}
        triggerClassName={cn(
          "h-9 w-full rounded-md border-input bg-card pl-8 pr-3 text-sm text-foreground",
          triggerClassName,
        )}
        onValueChange={onValueChange}
        {...(open !== undefined ? { open } : {})}
        {...(onOpenChange ? { onOpenChange } : {})}
        {...(footer ? { footer } : {})}
        {...(trigger ? { trigger } : {})}
        {...(triggerAriaLabelledBy !== undefined ? { triggerAriaLabelledBy } : {})}
        {...(triggerAriaDescribedBy !== undefined ? { triggerAriaDescribedBy } : {})}
        {...(popoverClassName !== undefined ? { className: popoverClassName } : {})}
      />
    </div>
  );
}
