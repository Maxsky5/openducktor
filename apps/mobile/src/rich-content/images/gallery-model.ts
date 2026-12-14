export type ImageGalleryItem = {
  readonly id: string;
  /** Device cache file URI (`file://...`), `data:image/...`, or remote `https://...` URL. */
  readonly uri: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly mediaType?: string | undefined;
  readonly unavailableLabel?: string | undefined;
};

export type ImageGallerySession = {
  readonly id: number;
  readonly items: readonly ImageGalleryItem[];
  readonly initialIndex: number;
};

export const GALLERY_MIN_ZOOM = 1;
export const GALLERY_MAX_ZOOM = 4;
export const GALLERY_ZOOM_THRESHOLD = 1.05;
const GALLERY_DOUBLE_TAP_ZOOM = 2.5;
const DISMISS_DISTANCE = 110;
const DISMISS_VELOCITY = 900;

export const clampGalleryIndex = (index: number, count: number): number => {
  if (count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, Math.trunc(index)));
};

export const galleryCounterLabel = (index: number, count: number): string | null =>
  count > 1 ? `${clampGalleryIndex(index, count) + 1} / ${count}` : null;

export const clampZoomScale = (scale: number): number => {
  "worklet";
  return Math.min(GALLERY_MAX_ZOOM, Math.max(GALLERY_MIN_ZOOM, scale));
};

export const nextDoubleTapScale = (currentScale: number): number => {
  "worklet";
  return currentScale > GALLERY_ZOOM_THRESHOLD ? GALLERY_MIN_ZOOM : GALLERY_DOUBLE_TAP_ZOOM;
};

export const clampPanOffset = (offset: number, scale: number, viewportSize: number): number => {
  "worklet";
  if (scale <= GALLERY_MIN_ZOOM || viewportSize <= 0) return 0;
  const limit = ((scale - 1) * viewportSize) / 2;
  return Math.min(limit, Math.max(-limit, offset));
};

export const shouldDismissOnVerticalDrag = (translateY: number, velocityY: number): boolean => {
  "worklet";
  return translateY > DISMISS_DISTANCE || (translateY > 24 && velocityY > DISMISS_VELOCITY);
};

export const filmstripScrollOffset = ({
  activeIndex,
  itemCount,
  thumbWidth,
  gap,
  paddingHorizontal,
  viewportWidth,
}: {
  activeIndex: number;
  itemCount: number;
  thumbWidth: number;
  gap: number;
  paddingHorizontal: number;
  viewportWidth: number;
}): number => {
  if (itemCount <= 1 || viewportWidth <= 0) return 0;
  const clamped = clampGalleryIndex(activeIndex, itemCount);
  const contentWidth =
    paddingHorizontal * 2 + itemCount * thumbWidth + Math.max(0, itemCount - 1) * gap;
  const maxScroll = Math.max(0, contentWidth - viewportWidth);
  if (maxScroll === 0) return 0;
  const thumbCenter = paddingHorizontal + clamped * (thumbWidth + gap) + thumbWidth / 2;
  return Math.min(maxScroll, Math.max(0, Math.round(thumbCenter - viewportWidth / 2)));
};
