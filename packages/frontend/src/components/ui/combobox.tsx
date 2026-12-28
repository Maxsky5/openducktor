import { cva } from "class-variance-authority";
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
  searchText?: string;
  searchKeywords?: string[];
  description?: string;
  accentColor?: string;
  icon?: ReactNode;
  secondaryLabel?: string;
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
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
  triggerAriaLabelledBy?: string | undefined;
  triggerAriaDescribedBy?: string | undefined;
  wrapLabels?: boolean;
  wrapTriggerLabel?: boolean;
  wrapOptionLabels?: boolean;
  matchAllSearchTerms?: boolean;
  searchable?: boolean;
  popoverSide?: "top" | "bottom";
  /** The edge of the trigger that the list lines up with. */
  popoverAlign?: "start" | "center" | "end";
  popoverAvoidCollisions?: boolean;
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

const comboboxTriggerValueVariants = cva("min-w-0 flex-1 pr-2 text-left", {
  variants: {
    wrap: {
      true: "whitespace-normal break-all leading-snug",
      false: "truncate",
    },
  },
});

const comboboxOptionItemVariants = cva("group/option justify-between", {
  variants: {
    wrap: {
      true: "items-start",
      false: "",
    },
  },
});

const comboboxOptionLabelRowVariants = cva("flex min-w-0 items-center gap-2", {
  variants: {
    wrap: {
      true: "whitespace-normal wrap-anywhere",
      false: "truncate",
    },
  },
});

const comboboxOptionLabelTextVariants = cva("", {
  variants: {
    wrap: {
      true: "whitespace-normal wrap-anywhere",
      false: "truncate",
    },
  },
});

const comboboxOptionDescriptionVariants = cva(
  "text-xs text-muted-foreground group-data-[selected=true]/option:text-accent-foreground",
  {
    variants: {
      wrap: {
        true: "whitespace-normal wrap-anywhere",
        false: "truncate",
      },
    },
  },
);

const normalizeSearchTerms = (query: string): string[] => {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 0);
};

const getOptionFilterKeywords = (option: ComboboxOption): string[] => {
  return [option.label, option.searchText, ...(option.searchKeywords ?? [])].filter(
    (keyword): keyword is string => Boolean(keyword),
  );
};

const getOptionSearchText = (option: ComboboxOption): string => {
  return (
    option.searchText ?? [option.label, ...(option.searchKeywords ?? [])].join(" ")
  ).toLowerCase();
};

const matchesAllTerms = (option: ComboboxOption, searchTerms: string[]): boolean => {
  if (searchTerms.length === 0) {
    return true;
  }

  const searchText = getOptionSearchText(option);
  return searchTerms.every((term) => searchText.includes(term));
};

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
    <span className={cn(comboboxOptionLabelRowVariants({ wrap: shouldWrap }), containerClassName)}>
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
      <span className={comboboxOptionLabelTextVariants({ wrap: shouldWrap })}>{option.label}</span>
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
        if (option.disabled === true) {
          return;
        }
        onValueChange(option.value);
        if (closeOnSelect !== false) onSelectComplete();
      }}
      className={comboboxOptionItemVariants({
        wrap: shouldWrapOptionLabels && !!option.description,
      })}
    >
      <div className="min-w-0 flex-1">
        <ComboboxOptionLabel option={option} shouldWrap={shouldWrapOptionLabels} />
        {option.description ? (
          <p className={comboboxOptionDescriptionVariants({ wrap: shouldWrapOptionLabels })}>
            {option.description}
          </p>
        ) : null}
      </div>
      {option.secondaryLabel ? (
        <span className="mr-1 shrink-0 text-xs font-medium text-muted-foreground group-data-[selected=true]/option:text-accent-foreground">
          {option.secondaryLabel}
        </span>
      ) : null}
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
  wrapTriggerLabel,
  wrapOptionLabels,
  matchAllSearchTerms = false,
  searchable = true,
  popoverSide = "bottom",
  popoverAlign = "start",
  popoverAvoidCollisions = true,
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

  const shouldWrapTriggerLabel = wrapLabels || wrapTriggerLabel === true;
  const shouldWrapOptionLabels = wrapLabels || wrapOptionLabels === true;
  const searchTerms = useMemo(() => normalizeSearchTerms(searchQuery), [searchQuery]);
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
    if (matchAllSearchTerms) {
      if (resolvedGroups) {
        return resolvedGroups.reduce<RenderGroup[]>((renderGroups, group, groupIndex) => {
          const filteredOptions = group.options.filter((option) =>
            matchesAllTerms(option, searchTerms),
          );
          if (filteredOptions.length === 0) {
            return renderGroups;
          }

          renderGroups.push({
            key: `${group.label}:${groupIndex}`,
            label: group.label,
            options: filteredOptions,
          });
          return renderGroups;
        }, []);
      }

      return [
        {
          key: "__ungrouped__",
          options: resolvedOptions.filter((option) => matchesAllTerms(option, searchTerms)),
        },
      ];
    }

    if (resolvedGroups) {
      return resolvedGroups.map((group, groupIndex) => ({
        key: `${group.label}:${groupIndex}`,
        label: group.label,
        options: group.options,
      }));
    }

    return [{ key: "__ungrouped__", options: resolvedOptions }];
  }, [matchAllSearchTerms, resolvedGroups, resolvedOptions, searchTerms]);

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
              shouldWrapTriggerLabel && "h-auto min-h-9 py-2",
              triggerClassName,
            )}
          >
            <span className={comboboxTriggerValueVariants({ wrap: shouldWrapTriggerLabel })}>
              {selected ? (
                <ComboboxOptionLabel option={selected} shouldWrap={shouldWrapTriggerLabel} />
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
        avoidCollisions={popoverAvoidCollisions}
        className={cn(
          // A closing list lets clicks through, so a quick click on the next control is not lost.
          "w-[var(--radix-popover-trigger-width)] p-0 data-[state=closed]:pointer-events-none",
          !popoverAvoidCollisions &&
            "flex max-h-[var(--radix-popover-content-available-height)] flex-col overflow-hidden",
          className,
        )}
      >
        <Command
          className={cn(!popoverAvoidCollisions && "min-h-0")}
          shouldFilter={searchable && !matchAllSearchTerms}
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
              !popoverAvoidCollisions && "min-h-0",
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
