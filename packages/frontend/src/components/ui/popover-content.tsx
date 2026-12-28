import * as PopoverPrimitive from "@radix-ui/react-popover";
import { type ComponentProps, type ReactElement, use } from "react";
import { cn } from "@/lib/utils";
import { FLOATING_COLLISION_PADDING } from "./floating-collision-padding";
import { PopoverMountedContext } from "./popover-mounted-context";

export function PopoverContent({
  className,
  sideOffset = 6,
  align = "start",
  collisionPadding = FLOATING_COLLISION_PADDING,
  portalContainer,
  ...props
}: ComponentProps<typeof PopoverPrimitive.Content> & {
  portalContainer?: HTMLElement | null;
}): ReactElement | null {
  if (!use(PopoverMountedContext) && !props.forceMount) return null;
  return (
    <PopoverPrimitive.Portal container={portalContainer ?? undefined}>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        data-page-occluder=""
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          "z-[90] w-72 rounded-lg border border-overlay-border bg-popover p-1 shadow-lg outline-none",
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}
