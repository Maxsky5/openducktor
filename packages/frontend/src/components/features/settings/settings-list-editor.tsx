import { CircleAlert, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SETTINGS_SPLIT_CLASS_NAME } from "./settings-modal-constants";
import { SettingsPicker, type SettingsListItem } from "./settings-picker";

export function SettingsListEditor({
  title,
  description,
  items,
  selectedId,
  disabled,
  addLabel,
  onSelect,
  onAdd,
  children,
}: {
  title: string;
  description: string;
  items: SettingsListItem[];
  selectedId: string | null;
  disabled: boolean;
  addLabel: string;
  onSelect: (id: string) => void;
  onAdd: () => void;
  children: ReactNode;
}) {
  return (
    <div className={SETTINGS_SPLIT_CLASS_NAME}>
      <aside
        className={cn(
          "flex min-h-0 min-w-0 items-center gap-2 border-b border-border bg-pane/50 p-2 lg:flex-col lg:items-stretch lg:gap-3 lg:border-b-0 lg:border-r lg:p-3",
          !selectedId && "max-lg:hidden",
        )}
      >
        <div className="hidden shrink-0 flex-col gap-1 lg:flex">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {title}
          </p>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        {selectedId ? (
          <div className="min-w-0 flex-1 lg:hidden">
            <SettingsPicker
              label={title}
              items={items}
              value={selectedId}
              disabled={disabled}
              onChange={onSelect}
            />
          </div>
        ) : null}
        <div className="hidden min-h-0 flex-1 flex-col gap-1 overflow-y-auto lg:flex">
          {items.map((item) => (
            <Button
              key={item.id}
              type="button"
              variant={item.id === selectedId ? "accent" : "ghost"}
              aria-current={item.id === selectedId ? "true" : undefined}
              className="w-full shrink-0 justify-between"
              disabled={disabled}
              onClick={() => onSelect(item.id)}
              title={item.errorTitle}
            >
              <span className="min-w-0 truncate text-left">{item.label}</span>
              {item.errorTitle ? (
                <CircleAlert className="ml-2 shrink-0 text-destructive-muted" aria-hidden="true" />
              ) : null}
            </Button>
          ))}
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="shrink-0 lg:w-full"
          disabled={disabled}
          onClick={onAdd}
        >
          {addLabel}
        </Button>
      </aside>
      <div
        key={selectedId}
        className="settings-pane min-h-0 min-w-0 overflow-y-auto p-4 max-lg:row-start-2"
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
