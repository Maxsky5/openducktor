import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useCallback, useContext, useMemo } from "react";
import type * as React from "react";
import { useMinimumLoader } from "@openducktor/frontend-core/lib/use-minimum-loader";
import { cn } from "@/lib/utils";
import type { DialogMotion } from "./dialog-presence";
import { observeDialogBodyGutter } from "./dialog-body-gutter";
import { observeDialogResize } from "./dialog-resize";
import { DialogRoot, useDialogOpen } from "./dialog-root";
import { DialogLoadingContent } from "./dialog-loading";
import { DialogLoadingContext } from "./dialog-loading-context";
import { afterDialogCloseAutoFocus } from "./open-dialogs";

function assignRef<T>(ref: React.Ref<T> | undefined, value: T): () => void {
  if (!ref) return () => {};
  if ("current" in ref) {
    ref.current = value;
    return () => {
      ref.current = null;
    };
  }
  const releaseRef = ref(value);
  return () => {
    if (releaseRef) releaseRef();
    else ref(null);
  };
}

type DialogBodyBleed =
  | boolean
  | {
      /** Horizontal margin bled into `DialogContent`'s padding (defaults to `1.5rem`). */
      x?: string;
      smX?: string;
      /** Target horizontal content inset from the dialog border (defaults to `x`). */
      inset?: string;
      smInset?: string;
    };

type DialogBodyStyle = React.CSSProperties & Partial<Record<`--dialog-bleed-${string}`, string>>;

function dialogBodyBleedStyle(bleed: DialogBodyBleed | undefined): DialogBodyStyle | undefined {
  if (!bleed || bleed === true) return undefined;
  const vars: DialogBodyStyle = {};
  if (bleed.x) vars["--dialog-bleed-x"] = bleed.x;
  if (bleed.smX) vars["--dialog-bleed-x-sm"] = bleed.smX;
  if (bleed.inset) vars["--dialog-bleed-inset"] = bleed.inset;
  if (bleed.smInset) vars["--dialog-bleed-inset-sm"] = bleed.smInset;
  return vars;
}

function Dialog(props: React.ComponentProps<typeof DialogRoot>) {
  return <DialogRoot {...props} data-slot="dialog" />;
}

function DialogTrigger(props: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogClose(props: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogPortal(props: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      data-page-occluder=""
      className={cn("fixed inset-0 z-[70] bg-scrim backdrop-blur-sm", className)}
      {...props}
    />
  );
}

function DialogContent({
  className,
  overlayClassName,
  positionerClassName,
  motion = "animated",
  resize,
  visualOverlay = false,
  children,
  closeButton,
  closeDisabled = false,
  loading,
  loadingLabel = "Loading…",
  onCloseAutoFocus,
  ref,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  overlayClassName?: string;
  /** Classes of the full-screen grid that places the dialog. */
  positionerClassName?: string;
  /** Use the same value in `useDialogPresence`. "instant" also resizes the dialog at once. */
  motion?: DialogMotion;
  /** Whether to observe and animate content-driven width/height changes. Defaults to `motion === "animated"`. */
  resize?: boolean;
  /** Renders a plain backdrop overlay for `modal={false}` dialogs without mutating `body.style.pointerEvents`. */
  visualOverlay?: boolean;
  closeButton?: React.ReactNode;
  /** Disables the default close button while a command runs. */
  closeDisabled?: boolean;
  /** Loads the body and its actions for at least 500 ms while the header stays visible. */
  loading?: boolean | undefined;
  loadingLabel?: string | undefined;
}) {
  const isOpen = useDialogOpen("DialogContent", "Dialog");
  const isLoading = useMinimumLoader(loading === true, isOpen);
  const shouldResize = resize ?? motion === "animated";
  const loadingState = useMemo(
    () => (loading === undefined ? null : { loading: isLoading, label: loadingLabel }),
    [loading, isLoading, loadingLabel],
  );
  const setContentRef = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      const stopObserving = shouldResize ? observeDialogResize(element) : () => {};
      const releaseRef = assignRef(ref, element);
      return () => {
        stopObserving();
        releaseRef();
      };
    },
    [shouldResize, ref],
  );
  const renderedCloseButton =
    closeButton === undefined ? (
      <DialogPrimitive.Close
        disabled={closeDisabled}
        className="absolute right-3 top-3 z-20 flex size-9 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
      >
        <X className="size-4" />
        <span className="sr-only">Close</span>
      </DialogPrimitive.Close>
    ) : (
      closeButton
    );

  return (
    <DialogPortal>
      {visualOverlay ? (
        <div
          aria-hidden="true"
          data-slot="dialog-overlay"
          data-page-occluder=""
          data-state={isOpen ? "open" : "closed"}
          data-motion={motion}
          className={cn("fixed inset-0 z-[70] bg-scrim", overlayClassName)}
        />
      ) : (
        <DialogOverlay className={overlayClassName} data-motion={motion} />
      )}
      <div
        data-slot="dialog-positioner"
        data-state={isOpen ? "open" : "closed"}
        data-motion={motion}
        className={cn(
          "fixed inset-0 z-[70] grid items-start justify-items-center overflow-y-auto p-4 sm:items-center",
          !isOpen && "pointer-events-none",
          positionerClassName,
        )}
      >
        <DialogPrimitive.Content
          data-slot="dialog-content"
          data-page-occluder=""
          data-motion={motion}
          ref={setContentRef}
          className={cn(
            "t-modal pointer-events-auto relative z-[70] flex outline-none w-full min-h-0 max-h-[calc(100dvh-2rem)] max-w-2xl flex-col overflow-hidden rounded-xl border border-overlay-border bg-dialog p-6 shadow-xl",
            shouldResize && "t-resize",
            className,
          )}
          {...props}
          onCloseAutoFocus={afterDialogCloseAutoFocus(onCloseAutoFocus)}
          aria-hidden={!isOpen}
          inert={!isOpen}
          aria-busy={isLoading || undefined}
        >
          <DialogLoadingContext value={loadingState}>{children}</DialogLoadingContext>
          {renderedCloseButton}
        </DialogPrimitive.Content>
      </div>
    </DialogPortal>
  );
}

function DialogBody({
  bleed = false,
  className,
  children,
  ref,
  style,
  ...props
}: React.ComponentProps<"div"> & {
  /**
   * Bleeds the body scrollport to the edges of a padded `DialogContent` while keeping content
   * aligned with the header and footer regardless of scrollbar gutter reservation.
   */
  bleed?: DialogBodyBleed;
}) {
  const state = useContext(DialogLoadingContext);
  const loading = state?.loading === true;
  const hasBleed = Boolean(bleed);
  const setBodyRef = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      const stopObserving = hasBleed ? observeDialogBodyGutter(element) : () => {};
      const releaseRef = assignRef(ref, element);
      return () => {
        stopObserving();
        releaseRef();
      };
    },
    [hasBleed, ref],
  );
  const bleedStyle = dialogBodyBleedStyle(bleed);
  return (
    <div
      data-slot="dialog-body"
      data-dialog-bleed={hasBleed ? "" : undefined}
      ref={setBodyRef}
      className={cn(
        "min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain",
        className,
        loading && !hasBleed && "px-6",
      )}
      style={bleedStyle ? { ...bleedStyle, ...style } : style}
      {...props}
      aria-busy={loading || undefined}
    >
      {state ? (
        <DialogLoadingContent loading={loading} label={state.label}>
          {children}
        </DialogLoadingContent>
      ) : (
        children
      )}
    </div>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex min-w-0 shrink-0 flex-col gap-1.5 bg-dialog pr-8", className)}
      {...props}
    />
  );
}

/**
 * Lays out footer children. With two children, the dismissal starts at the left and the action
 * ends at the right. With one child, add justify-end to place it at the right.
 */
function DialogFooter({ className, style, ...props }: React.ComponentProps<"div">) {
  const loading = useContext(DialogLoadingContext)?.loading === true;
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "mt-6 flex shrink-0 flex-col-reverse justify-between gap-2 bg-dialog [&_button]:min-h-11 sm:flex-row sm:[&_button]:min-h-9",
        className,
      )}
      {...props}
      inert={loading}
      aria-hidden={loading || undefined}
      style={{ ...style, display: loading ? "none" : style?.display }}
    />
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cn("min-w-0 wrap-anywhere text-lg font-semibold leading-6", className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      className={cn("min-w-0 wrap-anywhere text-sm leading-6 text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
};

export { useDialogPresence } from "./dialog-presence";
