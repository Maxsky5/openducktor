import { CircleAlert } from "lucide-react";
import { useId } from "react";
import { Combobox } from "@/components/ui/combobox";

export type SettingsListItem<Id extends string = string> = {
  id: Id;
  label: string;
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
        {current?.errorTitle && `, ${current.errorTitle}`}
      </span>
      <Combobox
        value={value}
        disabled={disabled}
        searchable={false}
        triggerAriaLabelledBy={labelId}
        triggerClassName="max-[25rem]:gap-0.5 max-[25rem]:px-1.5 max-[25rem]:text-xs max-[25rem]:[&>span]:pr-0"
        className="flex max-h-(--radix-popover-content-available-height) w-60 flex-col"
        options={items.map(({ id, label, errorTitle }) =>
          errorTitle
            ? {
                value: id,
                label,
                icon: <CircleAlert aria-hidden className="size-4 text-destructive-muted" />,
                description: errorTitle,
              }
            : { value: id, label },
        )}
        onValueChange={(next) => {
          const item = items.find((entry) => entry.id === next);
          if (item) onChange(item.id);
        }}
      />
    </>
  );
}
