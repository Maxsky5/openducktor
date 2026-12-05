import * as DialogPrimitive from "@radix-ui/react-dialog";
import { cva, type VariantProps } from "class-variance-authority";
import { X } from "lucide-react";
import { useCallback } from "react";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { DialogRoot, useDialogOpen } from "./dialog-root";
import { afterDialogCloseAutoFocus } from "./open-dialogs";
import { reserveToasterInset } from "./toaster-inset";

const Sheet = DialogRoot;
const SheetPortal = DialogPrimitive.Portal;

function SheetOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="sheet-overlay"
      data-page-occluder=""
      className={cn("fixed inset-0 z-50 bg-scrim backdrop-blur-sm", className)}
      {...props}
    />
  );
}

const sheetVariants = cva("fixed z-50 flex flex-col gap-4 bg-dialog p-6 shadow-xl", {
  variants: {
    side: {
      top: "inset-x-0 top-0 border-b border-overlay-border",
      bottom: "inset-x-0 bottom-0 border-t border-overlay-border",
      left: "inset-y-0 left-0 h-full w-full border-r border-overlay-border sm:max-w-xl",
      right: "inset-y-0 right-0 h-full w-full border-l border-overlay-border sm:max-w-2xl",
    },
  },
  defaultVariants: {
    side: "right",
  },
});

function SheetContent({
  className,
  children,
  side = "right",
  closeButton,
  visualOverlay = false,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> &
  VariantProps<typeof sheetVariants> & {
    closeButton?: React.ReactNode;
    visualOverlay?: boolean;
  }) {
  const isOpen = useDialogOpen("SheetContent", "Sheet");
  const renderedCloseButton =
    closeButton === undefined ? (
      <DialogPrimitive.Close className="absolute right-4 top-4 rounded-sm p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
        <X className="size-4" />
        <span className="sr-only">Close</span>
      </DialogPrimitive.Close>
    ) : (
      closeButton
    );

  return (
    <SheetPortal>
      {visualOverlay ? (
        <DialogPrimitive.Close asChild>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close sheet overlay"
            data-slot="sheet-overlay"
            data-page-occluder=""
            data-state={isOpen ? "open" : "closed"}
            className="fixed inset-0 z-50 bg-scrim backdrop-blur-sm"
          />
        </DialogPrimitive.Close>
      ) : (
        <SheetOverlay />
      )}
      <DialogPrimitive.Content
        data-slot="sheet-content"
        data-page-occluder=""
        data-side={side}
        className={cn(sheetVariants({ side }), className)}
        {...props}
        onCloseAutoFocus={afterDialogCloseAutoFocus(onCloseAutoFocus)}
        aria-hidden={!isOpen}
        inert={!isOpen}
      >
        {children}
        {renderedCloseButton}
      </DialogPrimitive.Content>
    </SheetPortal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("space-y-1.5 pr-8", className)} {...props} />;
}

/** The action bar at the bottom of a sheet. Toasts stay above it while it is on the screen. */
function SheetFooter({
  className,
  ref,
  ...props
}: Omit<React.ComponentProps<"div">, "ref"> & { ref?: React.RefObject<HTMLDivElement | null> }) {
  const attach = useCallback(
    (footer: HTMLDivElement | null) => {
      if (footer === null) return;
      if (ref) ref.current = footer;
      const releaseInset = reserveToasterInset(footer);
      return () => {
        releaseInset?.();
        if (ref) ref.current = null;
      };
    },
    [ref],
  );
  return (
    <div
      data-slot="sheet-footer"
      className={cn("flex-none border-t border-border bg-dialog px-5 py-3", className)}
      {...props}
      ref={attach}
    />
  );
}

function SheetTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cn("text-xl font-semibold tracking-tight", className)}
      {...props}
    />
  );
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

export { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle };
