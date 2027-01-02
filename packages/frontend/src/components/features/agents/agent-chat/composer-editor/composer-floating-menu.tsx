import { type ReactElement, type ReactNode, useState } from "react";
import { Popover } from "@/components/ui/popover-root";
import { PopoverAnchor } from "@/components/ui/popover-anchor";
import { PopoverContent } from "@/components/ui/popover-content";

/** The tallest menu: its rows and its header. */
const MENU_HEIGHT = 300;

const keepFocus = (event: Event): void => event.preventDefault();

/**
 * Shows the menu of an editor over the page. The scroll area of a dialog would cut a menu that is a
 * part of it. The menu keeps its side while it is open, so a shorter list does not move it.
 */
export function ComposerFloatingMenu({
  anchor,
  children,
}: {
  anchor: HTMLElement;
  children: ReactNode;
}): ReactElement {
  const [side] = useState<"top" | "bottom">(() => {
    const { top, bottom } = anchor.getBoundingClientRect();
    const below = window.innerHeight - bottom;
    return below >= MENU_HEIGHT || below >= top ? "bottom" : "top";
  });
  return (
    <Popover open>
      <PopoverAnchor virtualRef={{ current: anchor }} />
      <PopoverContent
        role="presentation"
        data-composer-menu=""
        side={side}
        sideOffset={8}
        avoidCollisions={false}
        portalContainer={anchor.closest<HTMLElement>("[data-slot='dialog-content']")}
        // The menu shows at once, as above a chat composer. Its rows leave room for its header.
        className="w-[min(28rem,var(--radix-popper-anchor-width))] animate-none! border-0 bg-transparent p-0 shadow-none [--composer-menu-room:calc(var(--radix-popper-available-height)-3rem)]"
        onOpenAutoFocus={keepFocus}
        onCloseAutoFocus={keepFocus}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
