import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { createContext, use } from "react";
import type * as React from "react";

import { cn } from "@/lib/utils";
import { useOverlayOpenState } from "./use-overlay-open-state";

/** The settings of the nearest provider, so a nested provider with the same settings is skipped. */
const ProviderSettingsContext = createContext<string | null>(null);

/**
 * Shares the open delay of its tooltips. The app root has one; a nested provider with the same
 * settings renders only its children, so each tooltip group does not add its own provider.
 */
function TooltipProvider({
  delayDuration,
  skipDelayDuration,
  disableHoverableContent,
  children,
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  const hasExplicitSettings =
    delayDuration !== undefined ||
    skipDelayDuration !== undefined ||
    disableHoverableContent !== undefined;
  const resolvedDelayDuration = delayDuration ?? 80;
  const settings = `${resolvedDelayDuration}|${skipDelayDuration ?? ""}|${disableHoverableContent ?? false}`;
  const inherited = use(ProviderSettingsContext);
  if (inherited !== null && (!hasExplicitSettings || inherited === settings)) return children;
  return (
    <ProviderSettingsContext value={settings}>
      <TooltipPrimitive.Provider
        delayDuration={resolvedDelayDuration}
        skipDelayDuration={skipDelayDuration}
        disableHoverableContent={disableHoverableContent}
      >
        {children}
      </TooltipPrimitive.Provider>
    </ProviderSettingsContext>
  );
}

/** False until the tooltip first opens; its content and portal mount only then. */
const ContentMountedContext = createContext(true);

/** Opens the tooltip of a trigger with `openOnClick`. */
const OpenTooltipContext = createContext<(open: boolean) => void>(() => {});

/**
 * A tooltip whose content mounts at its first open. A page has dozens of tooltips, and a closed
 * Radix content still mounts a portal and a presence for each one, which every hidden view then
 * renders again when it is shown. After the first open the content stays, so Radix keeps the
 * close animation.
 */
function Tooltip({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const { isOpen, mounted, handleOpenChange } = useOverlayOpenState({
    open,
    defaultOpen,
    onOpenChange,
    blockOpenWhileHidden: true,
  });
  return (
    <ContentMountedContext value={mounted}>
      <OpenTooltipContext value={handleOpenChange}>
        <TooltipPrimitive.Root
          data-slot="tooltip"
          open={isOpen}
          onOpenChange={handleOpenChange}
          {...props}
        />
      </OpenTooltipContext>
    </ContentMountedContext>
  );
}

/**
 * A click closes a tooltip by default. Set `openOnClick` on a trigger that has no other purpose than
 * its tooltip, because a touch screen has no hover.
 */
function TooltipTrigger({
  openOnClick = false,
  onClick,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger> & { openOnClick?: boolean }) {
  const setOpen = use(OpenTooltipContext);
  return (
    <TooltipPrimitive.Trigger
      data-slot="tooltip-trigger"
      onClick={(event) => {
        onClick?.(event);
        if (!openOnClick) return;
        // Radix does not close the tooltip after a prevented click.
        event.preventDefault();
        setOpen(true);
      }}
      {...props}
    />
  );
}

function TooltipContent({
  className,
  arrowClassName,
  sideOffset = 0,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content> & { arrowClassName?: string }) {
  if (!use(ContentMountedContext)) return null;
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        data-page-occluder=""
        sideOffset={sideOffset}
        className={cn(
          "bg-foreground text-background z-[100] w-fit origin-(--radix-tooltip-content-transform-origin) rounded-md px-3 py-1.5 text-xs text-balance",
          className,
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow
          className={cn(
            "bg-foreground fill-foreground size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px]",
            arrowClassName,
          )}
        />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
