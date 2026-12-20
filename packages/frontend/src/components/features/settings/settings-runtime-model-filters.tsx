import { type RefObject, useId } from "react";
import { Combobox } from "@/components/ui/combobox";
import { ToolbarSearchField } from "@/components/ui/search-field";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { cn } from "@/lib/utils";
import type { ModelFilters, ProviderGroup } from "./settings-runtime-models";

const statuses = [
  { value: "all", label: "All" },
  { value: "enabled", label: "Enabled" },
  { value: "disabled", label: "Disabled" },
] as const;

export function RuntimeModelFilters({
  filters,
  providers,
  disabled,
  searchRef,
  onChange,
}: {
  filters: ModelFilters;
  providers: ProviderGroup[];
  disabled: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  onChange: (patch: Partial<ModelFilters>) => void;
}) {
  const id = useId();
  const allProviders = useId();
  const multiple = providers.length > 1;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        data-profile-model-search
        className={cn(
          "min-w-0 flex-1",
          multiple ? "@max-[33rem]:basis-full" : "@max-[28rem]:basis-full",
        )}
      >
        <ToolbarSearchField
          id={id}
          size="lg"
          label="Search models"
          placeholder="Search models"
          title="Search by name, ID or provider"
          ref={searchRef}
          disabled={disabled}
          value={filters.search}
          onKeyDown={(event) => {
            if (event.key === "Escape" && event.defaultPrevented) onChange({ search: "" });
          }}
          onValueChange={(search) => onChange({ search })}
        />
      </div>
      {multiple ? (
        <Combobox
          value={filters.providerId || allProviders}
          options={[
            { value: allProviders, label: "All providers" },
            ...providers.map((group) => ({
              value: group.providerId,
              label: group.provider,
              secondaryLabel: `${group.enabled}/${group.models.length}`,
            })),
          ]}
          searchPlaceholder="Find a provider"
          listLabel="Provider"
          triggerClassName="w-44 @max-[39rem]:w-36 @max-[39rem]:gap-1 @max-[39rem]:px-2 @max-[39rem]:[&>span]:pr-0 @max-[33rem]:flex-1 @max-[26rem]:text-xs"
          className="flex max-h-(--radix-popover-content-available-height) w-64 flex-col"
          disabled={disabled}
          onValueChange={(value) => onChange({ providerId: value === allProviders ? "" : value })}
        />
      ) : null}
      <ToggleTabs
        aria-label="Model status"
        className="shrink-0"
        value={filters.status}
        disabled={disabled}
        onValueChange={(status) => onChange({ status })}
      >
        {statuses.map(({ value, label }) => (
          <ToggleTabsItem
            key={value}
            value={value}
            className="@max-[39rem]:px-2 @max-[26rem]:px-1.5 @max-[26rem]:text-xs"
          >
            {label}
          </ToggleTabsItem>
        ))}
      </ToggleTabs>
    </div>
  );
}
