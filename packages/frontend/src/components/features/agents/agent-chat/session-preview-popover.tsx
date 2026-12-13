import type { ReactElement, ReactNode } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";

/** The pointer rests this long on the anchor before its card opens. */
export const SESSION_CARD_OPEN_DELAY_MS = 500;

/** The card stays this long after the pointer leaves, so the pointer can move onto it. */
export const SESSION_CARD_CLOSE_DELAY_MS = 100;

/** One labeled fact of a session: its label, then its icon and value. */
export function SessionFact({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-center gap-2 font-medium text-foreground">{children}</dd>
    </>
  );
}

export function SessionPreviewPopover({
  anchor,
  label,
  dismiss,
  keepOpen,
  closeSoon,
  children,
}: {
  anchor: HTMLElement;
  label: string;
  dismiss: () => void;
  keepOpen: (() => void) | undefined;
  closeSoon: (() => void) | undefined;
  children: ReactNode;
}): ReactElement {
  return (
    <Popover open onOpenChange={(open) => !open && dismiss()}>
      <PopoverAnchor virtualRef={{ current: anchor }} />
      <PopoverContent
        aria-label={label}
        side="top"
        align="center"
        className="w-[22rem] max-w-[calc(100vw-2rem)] overflow-hidden p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onPointerEnter={keepOpen}
        onPointerLeave={closeSoon}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
