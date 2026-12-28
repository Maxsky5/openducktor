import { Check, History } from "lucide-react";
import { type ReactElement, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { AgentStudioSessionSelectorModel } from "./agent-studio-header.types";

export function SessionHistoryMenu({
  selector,
}: {
  selector: AgentStudioSessionSelectorModel;
}): ReactElement {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  /** Where the focus goes after a choice closed the menu. Null keeps the default of the popover. */
  const closeFocusRef = useRef<"composer" | "trigger" | null>(null);
  const selectedOption = selector.groups
    .flatMap((group) => group.options)
    .find((option) => option.value === selector.value);

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              ref={triggerRef}
              type="button"
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-foreground"
              disabled={selector.disabled}
              aria-label={
                selectedOption
                  ? `Session history, selected ${selectedOption.label}`
                  : "Session history"
              }
            >
              <History className="size-4" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {selectedOption ? `Session history · ${selectedOption.label}` : "Session history"}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        className="w-80 p-0"
        onCloseAutoFocus={(event) => {
          const closeFocus = closeFocusRef.current;
          closeFocusRef.current = null;
          if (closeFocus === null) return;
          event.preventDefault();
          if (closeFocus === "trigger") {
            requestAnimationFrame(() => triggerRef.current?.focus());
          }
        }}
      >
        <Command>
          <CommandInput placeholder="Search sessions…" className="h-8 text-sm" />
          <CommandList>
            <CommandEmpty>No sessions available.</CommandEmpty>
            {selector.groups.map((group) => (
              <CommandGroup key={group.label} heading={group.label}>
                {group.options.map((option) => (
                  <CommandItem
                    key={option.value}
                    value={`${group.label} ${option.label} ${option.description ?? ""}`}
                    onSelect={() => {
                      if (option.value === selector.value) {
                        setIsOpen(false);
                        return;
                      }

                      closeFocusRef.current = selector.shouldAutofocusComposerForValue(option.value)
                        ? "composer"
                        : "trigger";
                      selector.onValueChange(option.value);
                      setIsOpen(false);
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-foreground">{option.label}</p>
                      {option.description ? (
                        <p className="truncate text-[11px] text-muted-foreground">
                          {option.description}
                        </p>
                      ) : null}
                    </div>
                    {selector.value === option.value ? (
                      <Check className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
