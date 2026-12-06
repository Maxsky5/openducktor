import type { ReactElement, ReactNode } from "react";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  PANEL_TAB_TRIGGER_CLASS_NAME,
  PANEL_TABS_LIST_CLASS_NAME,
  panelTabClassName,
} from "./panel-tabs-classnames";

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
