import * as PopoverPrimitive from "@radix-ui/react-popover";
import { createContext, type ComponentProps, type ReactElement } from "react";
import { useOverlayOpenState } from "./use-overlay-open-state";

export const PopoverMountedContext = createContext(true);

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
