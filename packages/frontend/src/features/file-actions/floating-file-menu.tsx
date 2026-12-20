import type { ReactElement, ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ViewportBox } from "@/lib/link-open";
import type { FileMenuSource } from "./file-action-target";
import { FileMenuItems } from "./file-menu-items";
import { DROPDOWN_FILE_MENU } from "./file-menu-kits";

type FloatingMenuProps = {
  /** The box that the menu shows next to, such as a link or a row. */
  anchor: ViewportBox;
  /** The accessible name of the menu, such as the file name. */
  label: string;
  onClose: () => void;
  /** Extra attributes of the menu content, such as the marker of an owner that portals menus. */
  contentProps?: Record<`data-${string}`, string>;
};

/**
 * A menu that opens next to a box that is not a React element, such as a link in rendered
 * Markdown or a row of the file tree. An empty fixed box at the anchor is the trigger of the menu.
 * The box sits in the body, so a transformed ancestor of the owner cannot move it.
 */
function FloatingMenu({
  anchor,
  label,
  onClose,
  contentProps,
  children,
}: FloatingMenuProps & { children: ReactNode }): ReactElement {
  return (
    // A new anchor places the menu again, also for a second link with the same address.
    <DropdownMenu
      key={`${anchor.x}:${anchor.y}:${anchor.width}:${anchor.height}`}
      open
      modal={false}
      onOpenChange={(open) => !open && onClose()}
    >
      {/* oxlint-disable-next-line architecture/require-page-occluder -- The empty trigger box draws nothing. It is not an overlay. */}
      {createPortal(
        <DropdownMenuTrigger asChild>
          <span
            aria-hidden="true"
            tabIndex={-1}
            className="pointer-events-none fixed"
            style={{ left: anchor.x, top: anchor.y, width: anchor.width, height: anchor.height }}
          />
        </DropdownMenuTrigger>,
        document.body,
      )}
      <DropdownMenuContent
        align="start"
        aria-label={label}
        className="w-64"
        // The owner moves focus back to its link or row.
        onCloseAutoFocus={(event) => event.preventDefault()}
        {...contentProps}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The file menu next to a box. */
export function FloatingFileMenu({
  source,
  ...props
}: FloatingMenuProps & { source: FileMenuSource }): ReactElement {
  return (
    <FloatingMenu {...props}>
      <FileMenuItems kit={DROPDOWN_FILE_MENU} source={source} portalProps={props.contentProps} />
    </FloatingMenu>
  );
}

/** The menu of a link that cannot name a file, such as a network path. It shows only why. */
export function FloatingFileReasonMenu({
  reason,
  ...props
}: FloatingMenuProps & { reason: string }): ReactElement {
  return (
    <FloatingMenu {...props}>
      <DropdownMenuItem disabled className="whitespace-normal">
        {reason}
      </DropdownMenuItem>
    </FloatingMenu>
  );
}
