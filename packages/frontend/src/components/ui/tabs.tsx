import * as TabsPrimitive from "@radix-ui/react-tabs";
import type * as React from "react";
import { createContext, use } from "react";

import { cn } from "@/lib/utils";

function Tabs({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  );
}

const LIST_VARIANTS = {
  default: "h-9 p-[3px]",
  /** The look of a segmented radio group, for tabs in a page header. */
  segmented: "h-9 gap-1 p-1",
} as const;

const TRIGGER_VARIANTS = {
  default:
    "h-[calc(100%-1px)] border border-transparent text-muted-foreground hover:text-foreground data-[state=active]:border-border data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-sm",
  segmented:
    "h-7 text-muted-foreground transition-[background-color,color,box-shadow] hover:bg-segmented-selected/50 hover:text-foreground data-[state=active]:bg-segmented-selected data-[state=active]:text-foreground data-[state=active]:shadow-sm data-[state=active]:not-focus-visible:ring-1 data-[state=active]:not-focus-visible:ring-input",
} as const;

type TabsVariant = keyof typeof LIST_VARIANTS;

/** The variant of the list, which every trigger of the list takes. */
const TabsVariantContext = createContext<TabsVariant>("default");

function TabsList({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> & { variant?: TabsVariant }) {
  return (
    <TabsVariantContext value={variant}>
      <TabsPrimitive.List
        data-slot="tabs-list"
        data-variant={variant}
        className={cn(
          "inline-flex w-fit items-center justify-center rounded-lg bg-muted",
          LIST_VARIANTS[variant],
          className,
        )}
        {...props}
      />
    </TabsVariantContext>
  );
}

function TabsTrigger({
  className,
  onMouseDown,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const variant = use(TabsVariantContext);
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
        TRIGGER_VARIANTS[variant],
        className,
      )}
      onMouseDown={(event) => {
        onMouseDown?.(event);
        // Radix focuses the tab from script on mouse down. Chromium then keeps the keyboard focus
        // state of the field that had focus, so a click after typing would show the focus ring.
        if (!event.defaultPrevented && event.button === 0 && !event.ctrlKey) {
          event.currentTarget.focus({ focusVisible: false });
        }
      }}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 outline-none data-[state=inactive]:hidden", className)}
      {...props}
    />
  );
}

export { Tabs, TabsContent, TabsList, TabsTrigger };
