import { CircleAlert } from "lucide-react";
import { type ReactNode, useId } from "react";
import { Combobox } from "@/components/ui/combobox";

export type SettingsListItem<Id extends string = string> = {
  id: Id;
  label: string;
  icon?: ReactNode;
  description?: string;
  errorTitle?: string | undefined;
};

export function SettingsPicker<Id extends string>({
  label,
  items,
  value,
  disabled,
  onChange,
}: {
  label: string;
  items: readonly SettingsListItem<Id>[];
  value: Id;
  disabled: boolean;
  onChange: (next: Id) => void;
}) {
  const labelId = useId();
  const current = items.find((item) => item.id === value);
  return (
    <>
      <span id={labelId} className="sr-only">
        {label}, {current?.label}
        {current?.description && `, ${current.description}`}
        {current?.errorTitle && `, ${current.errorTitle}`}
      </span>
      <Combobox
        value={value}
        disabled={disabled}
        searchable={false}
        wrapOptionLabels
        triggerAriaLabelledBy={labelId}
        triggerClassName="max-[25rem]:gap-0.5 max-[25rem]:px-1.5 max-[25rem]:text-xs max-[25rem]:[&>span]:pr-0"
        className="flex max-h-(--radix-popover-content-available-height) min-w-[min(24rem,var(--radix-popover-content-available-width))] max-w-[var(--radix-popover-content-available-width)] flex-col"
        options={items.map(({ id, label, errorTitle, icon, description }) =>
          errorTitle
            ? {
                value: id,
                label,
                icon: <CircleAlert aria-hidden className="size-4 text-destructive-muted" />,
                description: errorTitle,
              }
            : {
                value: id,
                label,
                icon,
                ...(description && {
                  secondaryLabel: description,
                  ariaLabel: `${label} ${description}`,
                }),
              },
        )}
        onValueChange={(next) => {
          const item = items.find((entry) => entry.id === next);
          if (item) onChange(item.id);
        }}
      />
    </>
  );
}
