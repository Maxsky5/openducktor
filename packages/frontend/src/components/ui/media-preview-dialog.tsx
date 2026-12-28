import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Film,
  Minus,
  Plus,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  downloadCrossOriginMedia,
  isDirectDownloadUrl,
  resolveImageClipboardBlob,
  suggestMediaDownloadName,
} from "@/lib/image-actions";
import { useCopyImageToClipboard } from "@/lib/use-copy-image-to-clipboard";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";
import {
  clampPreviewValue,
  MEDIA_PREVIEW_MAX_ZOOM,
  MEDIA_PREVIEW_MIN_ZOOM,
  MEDIA_PREVIEW_ZOOM_STEP,
  type MediaElement,
  type MediaPreviewItem,
} from "./media-preview-model";
import { MediaPreviewStage } from "./media-preview-stage";
import { prefersReducedMotion } from "./motion";

export type { MediaPreviewItem } from "./media-preview-model";

type MediaPreviewDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  media: readonly MediaPreviewItem[];
  /** Zero-based slide index selected when opening a multi-item gallery. */
  initialIndex?: number;
  onMediaError?: (media: MediaPreviewItem) => void;
  trigger?: ReactNode;
  actions?: ReactNode;
  onCloseAutoFocus?: (event: Event) => void;
};

type ActiveSlideSelection = {
  id: string | null;
  fallbackIndex: number;
};

const clampSlideIndex = (index: number, length: number): number =>
  length <= 0 ? 0 : clampPreviewValue(Math.trunc(index), 0, length - 1);

const roundZoom = (value: number): number => Math.round(value * 100) / 100;

const selectionForIndex = (
  media: readonly MediaPreviewItem[],
  index: number,
): ActiveSlideSelection => {
  const clamped = clampSlideIndex(index, media.length);
  return {
    id: media[clamped]?.id ?? null,
    fallbackIndex: clamped,
  };
};

const resolveSlideIndex = (
  media: readonly MediaPreviewItem[],
  selection: ActiveSlideSelection,
): number => {
  if (media.length === 0) return 0;
  if (selection.id !== null) {
    const matched = media.findIndex((item) => item.id === selection.id);
    if (matched >= 0) return matched;
  }
  return clampSlideIndex(selection.fallbackIndex, media.length);
};

const clampZoomLevel = (nextZoom: number): number =>
  roundZoom(clampPreviewValue(nextZoom, MEDIA_PREVIEW_MIN_ZOOM, MEDIA_PREVIEW_MAX_ZOOM));

const isEditableKeyboardTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLInputElement ||
  target instanceof HTMLTextAreaElement ||
  target instanceof HTMLSelectElement;

type LightboxKeyHandlerContext = {
  hasMultiple: boolean;
  canGoPrev: boolean;
  canGoNext: boolean;
  clampedIndex: number;
  mediaLength: number;
  canZoomActive: boolean;
  selectSlide: (nextIndex: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
};

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const trapTabFocusWithin = (
  event: KeyboardEvent<HTMLDivElement>,
  container: HTMLDivElement | null,
): void => {
  if (!container) return;
  const focusable = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.offsetParent !== null || element === document.activeElement,
  );
  if (focusable.length === 0) {
    event.preventDefault();
    container.focus({ preventScroll: true });
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!first || !last) return;
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || active === container || !container.contains(active)) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    }
  } else if (active === last || !container.contains(active)) {
    event.preventDefault();
    first.focus({ preventScroll: true });
  }
};

const handleLightboxKeyDown = (
  event: KeyboardEvent<HTMLDivElement>,
  context: LightboxKeyHandlerContext,
  container: HTMLDivElement | null,
): void => {
  if (event.key === "Tab") {
    trapTabFocusWithin(event, container);
    return;
  }
  if (isEditableKeyboardTarget(event.target)) return;
  if (context.hasMultiple && !(event.target instanceof HTMLVideoElement)) {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (context.canGoPrev) context.selectSlide(context.clampedIndex - 1);
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      if (context.canGoNext) context.selectSlide(context.clampedIndex + 1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      context.selectSlide(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      context.selectSlide(context.mediaLength - 1);
      return;
    }
  }
  if (!context.canZoomActive) return;
  if (event.key === "+" || event.key === "=") {
    event.preventDefault();
    context.zoomIn();
  } else if (event.key === "-" || event.key === "_") {
    event.preventDefault();
    context.zoomOut();
  } else if (event.key === "0") {
    event.preventDefault();
    context.resetZoom();
  }
};

const buildSubtitleText = (activeItem: MediaPreviewItem | null, description: string): string => {
  const dimensions =
    activeItem?.kind === "image" && activeItem.width && activeItem.height
      ? `${activeItem.width} × ${activeItem.height}`
      : null;
  const base = (activeItem?.kind === "image" && activeItem.filePath) || description;
  return dimensions ? `${base} · ${dimensions}` : base;
};

const isRemoteMediaSource = (src: string): boolean =>
  !src.startsWith("blob:") && !src.startsWith("data:");

const resolveDialogLoadingState = (
  activeItem: MediaPreviewItem | null,
  settledItems: ReadonlySet<string>,
): boolean | undefined => {
  if (activeItem === null || !isRemoteMediaSource(activeItem.src)) return undefined;
  return !settledItems.has(activeItem.id);
};

export function MediaPreviewDialog({
  open,
  onOpenChange,
  title,
  description,
  media,
  initialIndex = 0,
  onMediaError,
  trigger,
  actions,
  onCloseAutoFocus,
}: MediaPreviewDialogProps): ReactElement {
  const dialogRef = useRef<HTMLDivElement>(null);
  const mediaRef = useRef(media);
  const previousOpenRef = useRef(open);
  const previousInitialIndexRef = useRef(initialIndex);

  const [failedSources, setFailedSources] = useState<ReadonlySet<string>>(() => new Set());
  const [settledItems, setSettledItems] = useState<ReadonlySet<string>>(() => new Set());
  const settledNodes = useRef(new WeakMap<MediaElement, string>());

  const [selection, setSelection] = useState<ActiveSlideSelection>(() =>
    selectionForIndex(media, initialIndex),
  );
  const [zoom, setZoom] = useState(MEDIA_PREVIEW_MIN_ZOOM);

  const clampedIndex = resolveSlideIndex(media, selection);
  const activeItem = media[clampedIndex] ?? null;
  const hasMultiple = media.length > 1;

  useLayoutEffect(() => {
    mediaRef.current = media;
  }, [media]);

  useEffect(() => {
    setFailedSources((previous) => (previous.size === 0 ? previous : new Set()));
  }, [open]);

  // Hide the app root from assistive technologies while open without mutating `body.style.pointerEvents`.
  useEffect(() => {
    if (!open) return;
    const root = document.getElementById("root");
    if (!root || root.hasAttribute("aria-hidden")) return;
    root.setAttribute("aria-hidden", "true");
    return () => {
      root.removeAttribute("aria-hidden");
    };
  }, [open]);

  // Reset to `initialIndex` only when opening the dialog or when the caller explicitly changes
  // `initialIndex` — never when live updates append or resolve sibling items while open.
  useLayoutEffect(() => {
    const openedNow = open && !previousOpenRef.current;
    const initialChangedWhileOpen = open && initialIndex !== previousInitialIndexRef.current;
    previousOpenRef.current = open;
    previousInitialIndexRef.current = initialIndex;
    if (!openedNow && !initialChangedWhileOpen) return;
    setSelection(selectionForIndex(mediaRef.current, initialIndex));
    setZoom(MEDIA_PREVIEW_MIN_ZOOM);
  }, [open, initialIndex]);

  const selectSlide = useCallback((nextIndex: number) => {
    setSelection(selectionForIndex(mediaRef.current, nextIndex));
    setZoom(MEDIA_PREVIEW_MIN_ZOOM);
  }, []);

  const applyZoom = useCallback((nextZoom: number) => {
    setZoom(clampZoomLevel(nextZoom));
  }, []);

  const resetZoom = useCallback(() => setZoom(MEDIA_PREVIEW_MIN_ZOOM), []);
  const zoomIn = useCallback(
    () => setZoom((current) => clampZoomLevel(current * MEDIA_PREVIEW_ZOOM_STEP)),
    [],
  );
  const zoomOut = useCallback(
    () => setZoom((current) => clampZoomLevel(current / MEDIA_PREVIEW_ZOOM_STEP)),
    [],
  );

  const handleMediaMount = useCallback((id: string, src: string, element: MediaElement) => {
    // Activity and exit animations can attach the same, already loaded DOM node again.
    const settled = settledNodes.current.get(element) === src;
    setSettledItems((previous) => {
      if (previous.has(id) === settled) return previous;
      const next = new Set(previous);
      if (settled) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const settleMedia = useCallback((item: MediaPreviewItem, element: MediaElement): void => {
    settledNodes.current.set(element, item.src);
    setSettledItems((previous) =>
      previous.has(item.id) ? previous : new Set(previous).add(item.id),
    );
  }, []);

  const handleMediaError = useCallback(
    (item: MediaPreviewItem, element: MediaElement): void => {
      settleMedia(item, element);
      if (onMediaError) {
        onMediaError(item);
        return;
      }
      setFailedSources((previous) => new Set(previous).add(item.src));
    },
    [onMediaError, settleMedia],
  );

  const isActiveFailed = activeItem !== null && failedSources.has(activeItem.src);
  const canZoomActive = activeItem?.kind === "image" && !isActiveFailed;
  const canGoPrev = hasMultiple && clampedIndex > 0;
  const canGoNext = hasMultiple && clampedIndex < media.length - 1;
  const slideTitle = activeItem?.title ?? title;

  return (
    <Dialog modal={false} trackModal open={open} onOpenChange={onOpenChange}>
      {trigger}
      <DialogContent
        visualOverlay
        resize={false}
        aria-modal="true"
        // Blob and data URLs already contain the bytes; omit loading wrapper for instant paint.
        loading={resolveDialogLoadingState(activeItem, settledItems)}
        loadingLabel="Loading preview…"
        ref={dialogRef}
        overlayClassName="t-lightbox"
        className="t-lightbox my-0 max-w-[min(96vw,76rem)] gap-3 border-border bg-dialog p-4 sm:p-5"
        onKeyDown={(event) =>
          handleLightboxKeyDown(
            event,
            {
              hasMultiple,
              canGoPrev,
              canGoNext,
              clampedIndex,
              mediaLength: media.length,
              canZoomActive,
              selectSlide,
              zoomIn,
              zoomOut,
              resetZoom,
            },
            dialogRef.current,
          )
        }
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          dialogRef.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="bg-dialog pr-10">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <DialogTitle className="min-w-0 truncate text-base font-semibold leading-6 sm:text-lg">
                {slideTitle}
              </DialogTitle>
              {hasMultiple ? (
                <span className="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
                  {clampedIndex + 1} / {media.length}
                </span>
              ) : null}
            </div>
            {activeItem && !isActiveFailed ? (
              <LightboxToolbar
                item={activeItem}
                zoom={zoom}
                canZoom={canZoomActive}
                showCopyAndDownload={actions === undefined}
                onZoomIn={zoomIn}
                onZoomOut={zoomOut}
                onResetZoom={resetZoom}
                onClose={() => onOpenChange(false)}
              />
            ) : null}
          </div>
          <DialogDescription className="truncate text-xs leading-5 text-muted-foreground">
            {buildSubtitleText(activeItem, description)}
          </DialogDescription>
        </DialogHeader>

        {hasMultiple ? (
          <span className="sr-only" aria-live="polite">
            Showing {clampedIndex + 1} of {media.length}: {slideTitle}
          </span>
        ) : null}

        <DialogBody className="-mx-4 flex flex-col gap-3 pl-4 pr-[max(0px,calc(1rem-var(--dialog-scrollbar-gutter,0px)))] sm:-mx-5 sm:pl-5 sm:pr-[max(0px,calc(1.25rem-var(--dialog-scrollbar-gutter,0px)))]">
          <div className="relative flex min-h-[220px] max-h-[72vh] flex-1 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/40 p-2">
            {activeItem ? (
              <MediaPreviewStage
                key={activeItem.id}
                item={activeItem}
                failed={isActiveFailed}
                zoom={zoom}
                onZoomChange={applyZoom}
                onMediaError={handleMediaError}
                onMediaSettled={settleMedia}
                onMediaMount={handleMediaMount}
              />
            ) : null}

            {hasMultiple ? (
              <LightboxNavButtons
                canGoPrev={canGoPrev}
                canGoNext={canGoNext}
                onPrev={() => selectSlide(clampedIndex - 1)}
                onNext={() => selectSlide(clampedIndex + 1)}
              />
            ) : null}
          </div>

          {hasMultiple ? (
            <LightboxFilmstrip media={media} activeIndex={clampedIndex} onSelect={selectSlide} />
          ) : null}
        </DialogBody>

        {actions ? (
          <DialogFooter className="mt-0 bg-dialog">
            {/* The footer stacks below sm, so fill the row to keep the actions right. */}
            <div className="flex w-full justify-end">{actions}</div>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function LightboxNavButtons({
  canGoPrev,
  canGoNext,
  onPrev,
  onNext,
}: {
  canGoPrev: boolean;
  canGoNext: boolean;
  onPrev: () => void;
  onNext: () => void;
}): ReactElement {
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="icon"
        aria-label="Previous image"
        disabled={!canGoPrev}
        onClick={onPrev}
        className="absolute left-2.5 top-1/2 z-10 size-9 -translate-y-1/2 rounded-full border border-border bg-card/90 text-foreground shadow-sm backdrop-blur-xs hover:bg-card disabled:opacity-35"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
      </Button>
      <Button
        type="button"
        variant="secondary"
        size="icon"
        aria-label="Next image"
        disabled={!canGoNext}
        onClick={onNext}
        className="absolute right-2.5 top-1/2 z-10 size-9 -translate-y-1/2 rounded-full border border-border bg-card/90 text-foreground shadow-sm backdrop-blur-xs hover:bg-card disabled:opacity-35"
      >
        <ChevronRight aria-hidden="true" className="size-4" />
      </Button>
    </>
  );
}

function LightboxZoomControls({
  zoom,
  onZoomIn,
  onZoomOut,
  onResetZoom,
}: {
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
}): ReactElement {
  const zoomPercent = `${Math.round(zoom * 100)}%`;
  return (
    <div className="mr-1 flex items-center rounded-md border border-border bg-muted/50 p-0.5">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7 text-muted-foreground hover:text-foreground"
        aria-label="Zoom out"
        title="Zoom out (-)"
        disabled={zoom <= MEDIA_PREVIEW_MIN_ZOOM}
        onClick={onZoomOut}
      >
        <Minus aria-hidden="true" className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 min-w-12 px-1.5 text-xs font-medium tabular-nums text-foreground"
        aria-label="Reset zoom"
        title="Reset zoom (0)"
        disabled={zoom === MEDIA_PREVIEW_MIN_ZOOM}
        onClick={onResetZoom}
      >
        {zoomPercent}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7 text-muted-foreground hover:text-foreground"
        aria-label="Zoom in"
        title="Zoom in (+)"
        disabled={zoom >= MEDIA_PREVIEW_MAX_ZOOM}
        onClick={onZoomIn}
      >
        <Plus aria-hidden="true" className="size-3.5" />
      </Button>
    </div>
  );
}

function LightboxCopyButton({ src }: { src: string }): ReactElement {
  const { copied, isCopying, copyImageBlob } = useCopyImageToClipboard();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-8 text-muted-foreground hover:text-foreground"
      aria-label={copied ? "Image copied" : "Copy image"}
      title={copied ? "Copied" : "Copy image"}
      aria-disabled={isCopying}
      aria-busy={isCopying}
      onClick={() => void copyImageBlob(() => resolveImageClipboardBlob(src))}
    >
      {copied ? (
        <Check aria-hidden="true" className="size-4 text-success-icon" />
      ) : (
        <Copy aria-hidden="true" className="size-4" />
      )}
    </Button>
  );
}

function LightboxDownloadButton({ item }: { item: MediaPreviewItem }): ReactElement {
  const [isDownloading, setIsDownloading] = useState(false);
  const downloadName = suggestMediaDownloadName({
    downloadName: item.downloadName,
    filePath: item.kind === "image" ? item.filePath : undefined,
    title: item.title,
    alt: item.kind === "image" ? item.alt : item.ariaLabel,
    mediaType: item.kind === "image" ? item.mediaType : undefined,
    src: item.src,
  });

  const handleCrossOriginDownload = async (): Promise<void> => {
    if (isDownloading) return;
    setIsDownloading(true);
    try {
      await downloadCrossOriginMedia(item.src, downloadName);
    } catch {
      toast.error("Could not download media", {
        description:
          "The remote host blocked direct download. Open the image in a browser to save it.",
      });
    } finally {
      setIsDownloading(false);
    }
  };

  if (isDirectDownloadUrl(item.src)) {
    return (
      <Button
        asChild
        variant="ghost"
        size="icon"
        className="size-8 text-muted-foreground hover:text-foreground"
      >
        <a href={item.src} download={downloadName} aria-label="Download media" title="Download">
          <Download aria-hidden="true" className="size-4" />
        </a>
      </Button>
    );
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-8 text-muted-foreground hover:text-foreground"
      aria-label="Download media"
      title="Download"
      aria-disabled={isDownloading}
      aria-busy={isDownloading}
      onClick={() => void handleCrossOriginDownload()}
    >
      <Download aria-hidden="true" className="size-4" />
    </Button>
  );
}

type LightboxToolbarProps = {
  item: MediaPreviewItem;
  zoom: number;
  canZoom: boolean;
  showCopyAndDownload: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onClose: () => void;
};

function LightboxToolbar({
  item,
  zoom,
  canZoom,
  showCopyAndDownload,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onClose,
}: LightboxToolbarProps): ReactElement {
  const onOpenFile = item.kind === "image" ? item.onOpenFile : undefined;

  return (
    <div className="flex shrink-0 items-center gap-1">
      {canZoom ? (
        <LightboxZoomControls
          zoom={zoom}
          onZoomIn={onZoomIn}
          onZoomOut={onZoomOut}
          onResetZoom={onResetZoom}
        />
      ) : null}

      {onOpenFile ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 text-muted-foreground hover:text-foreground"
          aria-label="Open file in workspace"
          title="Open file"
          onClick={(event) => {
            onOpenFile(event.currentTarget);
            onClose();
          }}
        >
          <ExternalLink aria-hidden="true" className="size-4" />
        </Button>
      ) : null}

      {showCopyAndDownload && item.kind === "image" ? (
        <LightboxCopyButton key={`copy:${item.id}`} src={item.src} />
      ) : null}

      {showCopyAndDownload ? (
        <LightboxDownloadButton key={`download:${item.id}`} item={item} />
      ) : null}
    </div>
  );
}

type LightboxFilmstripProps = {
  media: readonly MediaPreviewItem[];
  activeIndex: number;
  onSelect: (index: number) => void;
};

function LightboxFilmstrip({ media, activeIndex, onSelect }: LightboxFilmstripProps): ReactElement {
  const activeThumbRef = useRef<HTMLButtonElement>(null);
  const hasMountedRef = useRef(false);

  useEffect(() => {
    const thumb = activeThumbRef.current;
    const isInitialMount = !hasMountedRef.current;
    hasMountedRef.current = true;
    if (!thumb || (isInitialMount && activeIndex === 0)) return;
    // Defer initial alignment past first paint so opening never triggers a synchronous layout flush.
    if (isInitialMount) {
      const frame = requestAnimationFrame(() => {
        activeThumbRef.current?.scrollIntoView?.({
          block: "nearest",
          inline: "nearest",
          behavior: "instant",
        });
      });
      return () => cancelAnimationFrame(frame);
    }
    thumb.scrollIntoView?.({
      block: "nearest",
      inline: "nearest",
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  }, [activeIndex]);

  return (
    <div
      role="group"
      aria-label="Gallery filmstrip"
      className="flex items-center gap-2 overflow-x-auto pb-1 pt-0.5 [overscroll-behavior-x:contain]"
    >
      {media.map((item, index) => {
        const isActive = index === activeIndex;
        const itemLabel =
          item.title ?? (item.kind === "image" ? item.alt : item.ariaLabel) ?? `Item ${index + 1}`;
        return (
          <button
            key={item.id}
            ref={isActive ? activeThumbRef : undefined}
            type="button"
            aria-current={isActive ? "true" : undefined}
            aria-label={`View ${itemLabel} (${index + 1} of ${media.length})`}
            onClick={() => onSelect(index)}
            className={cn(
              "relative flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/60 outline-none transition-[opacity,border-color,transform] duration-150 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
              isActive
                ? "border-2 border-primary-emphasis opacity-100"
                : "border-border/80 opacity-65 hover:opacity-100",
            )}
          >
            {item.kind === "image" ? (
              <img
                src={item.thumbnailSrc ?? item.src}
                alt=""
                width={64}
                height={48}
                decoding={(item.thumbnailSrc ?? item.src).startsWith("blob:") ? "sync" : "async"}
                className="h-full w-full object-cover"
              />
            ) : (
              <Film aria-hidden="true" className="size-4 text-muted-foreground" />
            )}
          </button>
        );
      })}
    </div>
  );
}
