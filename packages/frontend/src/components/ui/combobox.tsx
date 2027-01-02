import { Check } from "lucide-react";
import {
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SelectFieldTrigger } from "@/components/ui/select-field-trigger";
import { cn } from "@/lib/utils";

export type ComboboxOption = {
  value: string;
  label: string;
  disabled?: boolean;
  searchKeywords?: string[];
  description?: string;
  accentColor?: string;
  icon?: ReactNode;
  secondaryLabel?: string;
  /** Content at the end of the row that needs more than a plain secondary label. */
  trailing?: ReactNode;
  ariaLabel?: string;
};

export type ComboboxGroup = {
  label: string;
  options: ComboboxOption[];
};

type ComboboxProps = {
  value: string;
  onValueChange: (value: string) => void;
  options: ComboboxOption[];
  groups?: ComboboxGroup[];
  placeholder?: ReactNode;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
  triggerAriaLabelledBy?: string | undefined;
  triggerAriaDescribedBy?: string | undefined;
  wrapLabels?: boolean;
  wrapOptionLabels?: boolean;
  searchable?: boolean;
  popoverSide?: "top" | "bottom";
  /** The edge of the trigger that the list lines up with. */
  popoverAlign?: "start" | "center" | "end";
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
  footer?: ReactNode;
  /** A custom trigger must supply its own disabled state and accessible name. */
  trigger?: ReactElement;
  /** The accessible name of the option list when no trigger label names it, such as "Reads". */
  listLabel?: string;
  /** False keeps the list open after a pick, so the user can pick several options in a row. */
  closeOnSelect?: boolean;
};

type RenderGroup = {
  key: string;
  label?: string;
  options: ComboboxOption[];
};

type ComboboxOptionLabelProps = {
  option: Pick<ComboboxOption, "accentColor" | "icon" | "label">;
  shouldWrap: boolean;
  containerClassName?: string;
};

type ComboboxOptionItemProps = {
  option: ComboboxOption;
  value: string;
  shouldWrapOptionLabels: boolean;
  /** False keeps the list open after a pick. Undefined closes it. */
  closeOnSelect: boolean | undefined;
  onValueChange: (value: string) => void;
  onSelectComplete: () => void;
};

type ComboboxGroupsProps = Omit<ComboboxOptionItemProps, "option"> & {
  groups: RenderGroup[];
};

const wrapText = (wrap: boolean): string => (wrap ? "whitespace-normal wrap-anywhere" : "truncate");

const getOptionFilterKeywords = (option: ComboboxOption): string[] => [
  option.label,
  ...(option.searchKeywords ?? []),
];

/** The accessible name of the option list: the trigger label, else the list label. */
type ListNameProps = Pick<ComponentProps<typeof CommandList>, "label" | "aria-labelledby">;

const listNameProps = (
  listLabel: string | undefined,
  labelledBy: string | undefined,
): ListNameProps => {
  const props: ListNameProps = {};
  if (listLabel) props.label = listLabel;
  if (labelledBy) props["aria-labelledby"] = labelledBy;
  return props;
};

function ComboboxOptionLabel({
  option,
  shouldWrap,
  containerClassName,
}: ComboboxOptionLabelProps): ReactElement {
  return (
    <span
      className={cn("flex min-w-0 items-center gap-2", wrapText(shouldWrap), containerClassName)}
    >
      {option.icon ? (
        <span className="inline-flex shrink-0 items-center text-muted-foreground">
          {option.icon}
        </span>
      ) : null}
      {option.accentColor ? (
        <span
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: option.accentColor }}
        />
      ) : null}
      <span className={wrapText(shouldWrap)}>{option.label}</span>
    </span>
  );
}

function ComboboxOptionItem({
  option,
  value,
  shouldWrapOptionLabels,
  closeOnSelect,
  onValueChange,
  onSelectComplete,
}: ComboboxOptionItemProps): ReactElement {
  return (
    <CommandItem
      value={option.value}
      aria-label={option.ariaLabel}
      keywords={getOptionFilterKeywords(option)}
      disabled={option.disabled === true}
      onSelect={() => {
        onValueChange(option.value);
        if (closeOnSelect !== false) onSelectComplete();
      }}
      className={cn(
        "group/option justify-between",
        shouldWrapOptionLabels && !!option.description && "items-start",
      )}
    >
      <div className="min-w-0 flex-1">
        <ComboboxOptionLabel option={option} shouldWrap={shouldWrapOptionLabels} />
        {option.description ? (
          <p
            className={cn(
              "text-xs text-muted-foreground group-data-[selected=true]/option:text-accent-foreground",
              wrapText(shouldWrapOptionLabels),
            )}
          >
            {option.description}
          </p>
        ) : null}
      </div>
      {option.secondaryLabel ? (
        <span className="mr-1 shrink-0 text-xs font-medium text-muted-foreground group-data-[selected=true]/option:text-accent-foreground">
          {option.secondaryLabel}
        </span>
      ) : null}
      {option.trailing}
      <Check
        className={cn(
          "ml-2 size-4 text-primary-emphasis transition-opacity",
          value === option.value ? "opacity-100" : "opacity-0",
        )}
      />
    </CommandItem>
  );
}

function ComboboxGroups({ groups, ...optionProps }: ComboboxGroupsProps): ReactElement {
  return (
    <>
      {groups.map((group) => (
        <CommandGroup key={group.key} {...(group.label ? { heading: group.label } : {})}>
          {group.options.map((option) => (
            <ComboboxOptionItem key={option.value} option={option} {...optionProps} />
          ))}
        </CommandGroup>
      ))}
    </>
  );
}

export function Combobox({
  value,
  onValueChange,
  options,
  groups,
  placeholder = "Select...",
  searchPlaceholder = "Search...",
  emptyText = "No option found.",
  disabled = false,
  className,
  triggerClassName,
  triggerAriaLabelledBy,
  triggerAriaDescribedBy,
  wrapLabels = false,
  wrapOptionLabels,
  searchable = true,
  popoverSide = "bottom",
  popoverAlign = "start",
  onOpenChange,
  open: controlledOpen,
  footer,
  trigger,
  listLabel,
  closeOnSelect,
}: ComboboxProps): ReactElement {
  const [internalOpen, setOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const [searchQuery, setSearchQuery] = useState("");
  const commandListRef = useRef<HTMLDivElement | null>(null);

  const shouldWrapOptionLabels = wrapLabels || wrapOptionLabels === true;
  const portalContainer =
    open && globalThis.document !== undefined && document.activeElement instanceof HTMLElement
      ? document.activeElement.closest<HTMLElement>("[data-slot='dialog-content']")
      : null;

  const resolvedOptions = useMemo(() => {
    if (!groups || groups.length === 0) {
      return options;
    }
    return groups.flatMap((group) => group.options);
  }, [groups, options]);

  const resolvedGroups = useMemo(() => {
    if (!groups || groups.length === 0) {
      return null;
    }
    return groups.filter((group) => group.options.length > 0);
  }, [groups]);

  const selected = useMemo(
    () => resolvedOptions.find((option) => option.value === value) ?? null,
    [resolvedOptions, value],
  );

  const groupsToRender = useMemo<RenderGroup[]>(() => {
    if (resolvedGroups) {
      return resolvedGroups.map((group, groupIndex) => ({
        key: `${group.label}:${groupIndex}`,
        label: group.label,
        options: group.options,
      }));
    }

    return [{ key: "__ungrouped__", options: resolvedOptions }];
  }, [resolvedGroups, resolvedOptions]);

  const handleOpenChange = (nextOpen: boolean): void => {
    if (controlledOpen === undefined) setOpen(nextOpen);
    if (!nextOpen) {
      setSearchQuery("");
    }
    onOpenChange?.(nextOpen);
  };

  const handleSearchQueryChange = (nextQuery: string): void => {
    const list = commandListRef.current;
    if (open && list && list.scrollTop !== 0) {
      list.scrollTop = 0;
    }

    setSearchQuery(nextQuery);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        {trigger ?? (
          <SelectFieldTrigger
            disabled={disabled}
            aria-labelledby={triggerAriaLabelledBy}
            aria-describedby={triggerAriaDescribedBy}
            className={cn(
              // A wrapped value needs its full height, or it covers the content around the field.
              wrapLabels && "h-auto min-h-9 py-2",
              triggerClassName,
            )}
          >
            <span
              className={cn(
                "min-w-0 flex-1 pr-2 text-left",
                wrapLabels ? "whitespace-normal break-all leading-snug" : "truncate",
              )}
            >
              {selected ? (
                <ComboboxOptionLabel option={selected} shouldWrap={wrapLabels} />
              ) : (
                placeholder
              )}
            </span>
          </SelectFieldTrigger>
        )}
      </PopoverTrigger>
      <PopoverContent
        aria-labelledby={triggerAriaLabelledBy}
        portalContainer={portalContainer}
        onOpenAutoFocus={(event) => {
          if (searchable) return;
          event.preventDefault();
          commandListRef.current?.focus({ preventScroll: true });
        }}
        side={popoverSide}
        align={popoverAlign}
        className={cn(
          // A closing list lets clicks through, so a quick click on the next control is not lost.
          "w-[var(--radix-popover-trigger-width)] p-0 data-[state=closed]:pointer-events-none",
          className,
        )}
      >
        <Command
          shouldFilter={searchable}
          // The list opens on the current value, so assistive tech announces it as selected.
          defaultValue={value}
        >
          {searchable && (
            <CommandInput
              disabled={disabled}
              placeholder={searchPlaceholder}
              value={searchQuery}
              onValueChange={handleSearchQueryChange}
            />
          )}
          <CommandList
            ref={commandListRef}
            className={cn(
              "rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            )}
            {...listNameProps(listLabel, triggerAriaLabelledBy)}
          >
            <CommandEmpty>{emptyText}</CommandEmpty>
            <ComboboxGroups
              groups={groupsToRender}
              value={value}
              shouldWrapOptionLabels={shouldWrapOptionLabels}
              onValueChange={onValueChange}
              closeOnSelect={closeOnSelect}
              onSelectComplete={() => handleOpenChange(false)}
            />
          </CommandList>
        </Command>
        {footer}
      </PopoverContent>
    </Popover>
  );
}
