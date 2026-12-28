import * as PopoverPrimitive from "@radix-ui/react-popover";
import type { ComponentProps, ReactElement } from "react";
import { PopoverMountedContext } from "./popover-mounted-context";
import { useOverlayOpenState } from "./use-overlay-open-state";

export function Popover({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: ComponentProps<typeof PopoverPrimitive.Root>): ReactElement {
  const { isOpen, mounted, handleOpenChange } = useOverlayOpenState({
    open,
    defaultOpen,
    onOpenChange,
  });
  return (
    <PopoverMountedContext value={mounted}>
      <PopoverPrimitive.Root
        data-slot="popover"
        open={isOpen}
        onOpenChange={handleOpenChange}
        {...props}
      />
    </PopoverMountedContext>
  );
}
