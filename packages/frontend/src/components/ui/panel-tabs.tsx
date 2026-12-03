import type { ReactElement, ReactNode } from "react";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

/** The tab list of a panel tab strip, such as the right and bottom panels of a session. */
export const PANEL_TABS_LIST_CLASS_NAME =
  "h-7 w-max justify-start gap-1 rounded-none bg-transparent px-0.5 py-0";

/** One tab of a panel tab strip. The tab holds its trigger and, for a closable tab, Close. */
export const panelTabClassName = (isSelected: boolean): string =>
  cn(
    "group relative inline-flex h-7 min-w-0 shrink-0 select-none items-center rounded-md transition-colors",
    isSelected
      ? "bg-muted text-foreground ring-1 ring-border ring-inset dark:bg-selected-surface dark:ring-0"
      : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
  );

/** The trigger of a panel tab. A closable tab keeps room for Close at the right. */
export const PANEL_TAB_TRIGGER_CLASS_NAME =
  "h-7 min-w-0 flex-1 justify-start gap-1.5 rounded-md border-0 bg-transparent py-0 pl-2 text-xs font-medium text-inherit shadow-none outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:border-transparent data-[state=active]:bg-transparent data-[state=active]:text-inherit data-[state=active]:shadow-none";

/** The tabs of a panel that are always there, so they have no Close. */
export function PanelTabsList({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement {
  return (
    <TabsList aria-label={label} className={PANEL_TABS_LIST_CLASS_NAME}>
      {children}
    </TabsList>
  );
}

/** A panel tab without Close, as the session panel tabs look. */
export function PanelTab({
  value,
  isSelected,
  icon,
  children,
}: {
  value: string;
  isSelected: boolean;
  icon: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <div className={panelTabClassName(isSelected)}>
      <TabsTrigger value={value} className={cn(PANEL_TAB_TRIGGER_CLASS_NAME, "pr-2.5")}>
        <span aria-hidden="true" className="inline-flex shrink-0 [&_svg]:size-3.5">
          {icon}
        </span>
        <span className="min-w-0 truncate">{children}</span>
      </TabsTrigger>
    </div>
  );
}
