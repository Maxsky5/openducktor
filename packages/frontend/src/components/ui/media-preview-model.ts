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

export const MEDIA_PREVIEW_MIN_ZOOM = 1;
export const MEDIA_PREVIEW_MAX_ZOOM = 5;
export const MEDIA_PREVIEW_ZOOM_STEP = 1.25;

export const clampPreviewValue = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));
