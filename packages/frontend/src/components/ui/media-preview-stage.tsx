import {
  type PointerEvent,
  type ReactElement,
  type WheelEvent,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";

export type MediaPreviewItem =
  | {
      id: string;
      kind: "image";
      src: string;
      alt: string;
      unavailableLabel?: string | undefined;
      /** Optional slide title shown in the lightbox header instead of the dialog title. */
      title?: string | undefined;
      /** Optional filename used by the Download action. */
      downloadName?: string | undefined;
      /** Optional MIME type such as `image/png`. */
      mediaType?: string | undefined;
      /** Optional file path shown as metadata and passed to `onOpenFile`. */
      filePath?: string | undefined;
      /** Optional downscaled thumbnail URL for compact filmstrip previews; `src` stays full-res. */
      thumbnailSrc?: string | undefined;
      /** Optional natural pixel width. */
      width?: number | undefined;
      /** Optional natural pixel height. */
      height?: number | undefined;
      /** Opens the underlying file in the workspace viewer. */
      onOpenFile?: ((trigger: HTMLElement) => void) | undefined;
    }
  | {
      id: string;
      kind: "video";
      src: string;
      ariaLabel: string;
      title?: string | undefined;
      downloadName?: string | undefined;
    };

export type MediaElement = HTMLImageElement | HTMLVideoElement;

export type MediaHandlers = {
  onMediaMount: (id: string, src: string, element: MediaElement) => void;
  onMediaSettled: (item: MediaPreviewItem, element: MediaElement) => void;
  onMediaError: (item: MediaPreviewItem, element: MediaElement) => void;
};

export const MEDIA_PREVIEW_MIN_ZOOM = 1;
export const MEDIA_PREVIEW_MAX_ZOOM = 5;
export const MEDIA_PREVIEW_ZOOM_STEP = 1.25;

type PanOffset = { x: number; y: number };
type DragOrigin = {
  pointerId: number;
  clientX: number;
  clientY: number;
  originX: number;
  originY: number;
  maxX: number;
  maxY: number;
};

const ZERO_PAN: PanOffset = { x: 0, y: 0 };

export const clampPreviewValue = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

type MediaPreviewStageProps = {
  item: MediaPreviewItem;
  failed: boolean;
  zoom: number;
  onZoomChange: (zoom: number) => void;
} & MediaHandlers;

type ImagePreviewStageProps = {
  item: Extract<MediaPreviewItem, { kind: "image" }>;
  zoom: number;
  onZoomChange: (zoom: number) => void;
} & MediaHandlers;

type PreviewVideoProps = {
  item: Extract<MediaPreviewItem, { kind: "video" }>;
} & MediaHandlers;

const stageCursorClass = (zoom: number, dragging: boolean): string => {
  if (zoom <= MEDIA_PREVIEW_MIN_ZOOM) return "cursor-zoom-in";
  return dragging ? "cursor-grabbing" : "cursor-grab";
};

const createDragOrigin = (
  event: PointerEvent<HTMLDivElement>,
  rect: DOMRect | undefined,
  effectivePan: PanOffset,
  zoom: number,
): DragOrigin => ({
  pointerId: event.pointerId,
  clientX: event.clientX,
  clientY: event.clientY,
  originX: effectivePan.x,
  originY: effectivePan.y,
  maxX: rect ? ((zoom - 1) * rect.width) / 2 : 400,
  maxY: rect ? ((zoom - 1) * rect.height) / 2 : 300,
});

const computeDraggedPan = (start: DragOrigin, clientX: number, clientY: number): PanOffset => ({
  x: clampPreviewValue(start.originX + (clientX - start.clientX), -start.maxX, start.maxX),
  y: clampPreviewValue(start.originY + (clientY - start.clientY), -start.maxY, start.maxY),
});

const imageTransformStyle = (zoom: number, pan: PanOffset): { transform: string } | undefined =>
  zoom > MEDIA_PREVIEW_MIN_ZOOM || pan.x !== 0 || pan.y !== 0
    ? { transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})` }
    : undefined;

export function MediaPreviewStage({
  item,
  failed,
  zoom,
  onZoomChange,
  onMediaError,
  onMediaSettled,
  onMediaMount,
}: MediaPreviewStageProps): ReactElement {
  if (failed) {
    return (
      <p role="alert" className="rounded border border-border bg-muted/50 px-3 py-2 text-xs">
        {item.kind === "image"
          ? (item.unavailableLabel ?? "Preview unavailable.")
          : "Preview unavailable."}
      </p>
    );
  }

  if (item.kind === "video") {
    return (
      <PreviewVideo
        item={item}
        onMediaError={onMediaError}
        onMediaSettled={onMediaSettled}
        onMediaMount={onMediaMount}
      />
    );
  }

  return (
    <ImagePreviewStage
      item={item}
      zoom={zoom}
      onZoomChange={onZoomChange}
      onMediaError={onMediaError}
      onMediaSettled={onMediaSettled}
      onMediaMount={onMediaMount}
    />
  );
}

function ImagePreviewStage({
  item,
  zoom,
  onZoomChange,
  onMediaError,
  onMediaSettled,
  onMediaMount,
}: ImagePreviewStageProps): ReactElement {
  const stageRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<DragOrigin | null>(null);
  const [prevZoom, setPrevZoom] = useState(zoom);
  const [pan, setPan] = useState<PanOffset>(ZERO_PAN);
  const [isDragging, setIsDragging] = useState(false);

  if (prevZoom !== zoom) {
    setPrevZoom(zoom);
    if (zoom <= MEDIA_PREVIEW_MIN_ZOOM) {
      setPan(ZERO_PAN);
      setIsDragging(false);
    }
  }

  const { id, src } = item;
  const setImageRef = useCallback(
    (image: HTMLImageElement | null) => {
      if (image) onMediaMount(id, src, image);
    },
    [id, src, onMediaMount],
  );

  const isZoomed = zoom > MEDIA_PREVIEW_MIN_ZOOM;
  const effectivePan = isZoomed ? pan : ZERO_PAN;
  const dragging = isDragging && isZoomed;

  const handleDoubleClick = (): void => {
    onZoomChange(isZoomed ? MEDIA_PREVIEW_MIN_ZOOM : 2);
  };

  const handleWheel = (event: WheelEvent<HTMLDivElement>): void => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    onZoomChange(zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15));
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (!isZoomed || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragStartRef.current = createDragOrigin(
      event,
      stageRef.current?.getBoundingClientRect(),
      effectivePan,
      zoom,
    );
    setIsDragging(true);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const start = dragStartRef.current;
    if (!isZoomed || !start || start.pointerId !== event.pointerId) return;
    setPan(computeDraggedPan(start, event.clientX, event.clientY));
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>): void => {
    const start = dragStartRef.current;
    if (!start || start.pointerId !== event.pointerId) return;
    dragStartRef.current = null;
    setIsDragging(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <div
      ref={stageRef}
      onDoubleClick={handleDoubleClick}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      className={cn(
        "flex h-full w-full items-center justify-center select-none",
        stageCursorClass(zoom, dragging),
      )}
    >
      <img
        ref={setImageRef}
        src={item.src}
        alt={item.alt}
        width={item.width}
        height={item.height}
        decoding={item.src.startsWith("blob:") ? "sync" : "async"}
        draggable={false}
        style={imageTransformStyle(zoom, effectivePan)}
        className={cn(
          "max-h-[68vh] max-w-full rounded object-contain",
          !dragging && "transition-transform duration-150 motion-reduce:transition-none",
        )}
        onError={(event) => onMediaError(item, event.currentTarget)}
        onLoad={(event) => onMediaSettled(item, event.currentTarget)}
      />
    </div>
  );
}

function PreviewVideo({
  item,
  onMediaError,
  onMediaSettled,
  onMediaMount,
}: PreviewVideoProps): ReactElement {
  const ref = useRef<HTMLVideoElement>(null);
  const { id, src } = item;
  const setVideoRef = useCallback(
    (video: HTMLVideoElement | null) => {
      ref.current = video;
      if (video) onMediaMount(id, src, video);
    },
    [id, src, onMediaMount],
  );
  useLayoutEffect(() => {
    const video = ref.current;
    // Activity keeps the video DOM when it hides the chat.
    return () => video?.pause();
  }, [item.src]);
  return (
    <video
      ref={setVideoRef}
      src={item.src}
      aria-label={item.ariaLabel}
      className="max-h-[68vh] w-full object-contain"
      controls
      autoPlay
      muted
      playsInline
      onError={(event) => onMediaError(item, event.currentTarget)}
      onLoadedData={(event) => onMediaSettled(item, event.currentTarget)}
    >
      <track kind="captions" />
    </video>
  );
}
