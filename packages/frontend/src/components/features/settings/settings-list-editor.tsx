import { CircleAlert, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SETTINGS_SPLIT_CLASS_NAME } from "./settings-modal-constants";
import { SettingsPicker, type SettingsListItem } from "./settings-picker";

export function SettingsListEditor({
  title,
  items,
  selectedId,
  disabled,
  onSelect,
  children,
  ...controls
}: {
  title: string;
  items: SettingsListItem[];
  selectedId: string | null;
  disabled: boolean;
  onSelect: (id: string) => void;
  children: ReactNode;
} & ({ headerAction: ReactNode } | { description: string; addLabel: string; onAdd: () => void })) {
  const singleItem = "headerAction" in controls && items.length === 1 ? items[0] : null;
  return (
    <div
      className={cn(SETTINGS_SPLIT_CLASS_NAME, "md:grid-cols-[224px_minmax(0,1fr)] md:grid-rows-1")}
    >
      <aside
        className={cn(
          "flex min-h-0 min-w-0 items-center gap-2 border-b border-border bg-pane/50 p-2 md:flex-col md:items-stretch md:gap-3 md:border-b-0 md:border-r md:p-3",
          !selectedId && "max-md:hidden",
          "headerAction" in controls && "max-md:px-4 max-md:py-3",
        )}
      >
        {"description" in controls && (
          <div className="hidden shrink-0 flex-col gap-1 md:flex">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {title}
            </p>
            <p className="text-xs text-muted-foreground">{controls.description}</p>
          </div>
        )}
        {singleItem ? (
          <div className="flex min-w-0 flex-1 items-center gap-2.5 text-sm font-semibold md:hidden">
            {singleItem.icon}
            <span className="line-clamp-2 wrap-anywhere">{singleItem.label}</span>
          </div>
        ) : selectedId ? (
          <div className="min-w-0 flex-1 md:hidden">
            <SettingsPicker
              label={title}
              items={items}
              value={selectedId}
              disabled={disabled}
              onChange={onSelect}
            />
          </div>
        ) : null}
        {"headerAction" in controls && controls.headerAction}
        <div className="hidden min-h-0 flex-1 flex-col gap-1 overflow-y-auto md:flex">
          {items.map((item) => (
            <Button
              key={item.id}
              type="button"
              variant={item.id === selectedId ? "accent" : "ghost"}
              aria-current={item.id === selectedId ? "true" : undefined}
              className={cn(
                "w-full shrink-0 justify-between",
                item.icon && "h-auto min-h-9 justify-start gap-2.5",
              )}
              disabled={disabled}
              onClick={() => onSelect(item.id)}
              title={item.errorTitle ?? item.label}
            >
              {item.icon}
              <span
                className={cn(
                  "min-w-0 text-left",
                  item.icon ? "line-clamp-2 whitespace-normal wrap-anywhere" : "truncate",
                )}
              >
                {item.label}
              </span>
              {item.description && <span className="sr-only">{item.description}</span>}
              {item.errorTitle ? (
                <CircleAlert className="ml-2 shrink-0 text-destructive-muted" aria-hidden="true" />
              ) : null}
            </Button>
          ))}
        </div>
        {"onAdd" in controls && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0 md:w-full"
            disabled={disabled}
            onClick={controls.onAdd}
          >
            {controls.addLabel}
          </Button>
        )}
      </aside>
      <div
        key={selectedId}
        className="settings-pane min-h-0 min-w-0 overflow-y-auto p-4 max-md:row-start-2"
      >
        {children}
      </div>
    </div>
  );
}

export function SettingsListEditorCard({
  title,
  description,
  disabled,
  onDelete,
  children,
}: {
  title: string;
  description: ReactNode;
  disabled: boolean;
  onDelete: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 rounded-md border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="text-base font-semibold wrap-anywhere text-foreground">{title}</h3>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={disabled}
          onClick={onDelete}
        >
          <Trash2 aria-hidden="true" />
          Delete
        </Button>
      </div>
      {children}
    </div>
  );
}

export function SettingsListEditorEmptyState({
  title,
  children,
  addLabel,
  disabled,
  onAdd,
}: {
  title: string;
  children: ReactNode;
  addLabel: string;
  disabled: boolean;
  onAdd: () => void;
}) {
  return (
    <div className="flex min-h-[360px] items-center justify-center rounded-md border border-dashed border-border bg-card p-6 text-center">
      <div className="flex max-w-md flex-col items-center gap-4">
        <h3 className="text-base font-semibold text-foreground">{title}</h3>
        {children}
        <Button type="button" disabled={disabled} onClick={onAdd}>
          {addLabel}
        </Button>
      </div>
    </div>
  );
}
