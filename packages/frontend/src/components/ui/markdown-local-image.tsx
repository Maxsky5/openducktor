import type { RunnerId } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { type CSSProperties, type ReactElement, useEffect } from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useEmbeddedRunnerId } from "@openducktor/frontend-core/queries/runners";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { localImageDataUrl, localImageQueryOptions } from "@/state/queries/local-images";
import {
  IMAGE_MEDIA_TYPE_ATTR,
  LOCAL_IMAGE_PATH_ATTR,
  MARKDOWN_IMAGE_CLASS_NAME,
} from "./markdown-variants";

type ImageDimensions = { readonly width: number; readonly height: number };

const MAX_KNOWN_DIMENSIONS = 256;
const knownDimensionsByPath = new Map<string, ImageDimensions>();

const rememberDimensions = (path: string, width?: number, height?: number): void => {
  if (!width || !height || width <= 0 || height <= 0) return;
  if (knownDimensionsByPath.has(path)) {
    knownDimensionsByPath.delete(path);
  } else if (knownDimensionsByPath.size >= MAX_KNOWN_DIMENSIONS) {
    const oldest = knownDimensionsByPath.keys().next().value;
    if (oldest !== undefined) knownDimensionsByPath.delete(oldest);
  }
  knownDimensionsByPath.set(path, { width, height });
};

/** A Markdown image of a host file, such as `![Shot](/tmp/shot.png)` in an agent reply. */
export function MarkdownLocalImage({
  path,
  alt,
  title,
  runnerId: explicitRunnerId,
  className,
}: {
  path: string;
  alt?: string | undefined;
  title?: string | undefined;
  runnerId?: RunnerId | null | undefined;
  className?: string | undefined;
}): ReactElement {
  // Prefer the session's owning runner when provided; fall back to the host's embedded runner.
  const embeddedRunnerId = useEmbeddedRunnerId();
  const runnerId = explicitRunnerId ?? embeddedRunnerId;
  const image = useQuery(localImageQueryOptions(runnerId, path));
  const dataWidth = image.data?.width;
  const dataHeight = image.data?.height;

  useEffect(() => {
    rememberDimensions(path, dataWidth, dataHeight);
  }, [dataHeight, dataWidth, path]);

  if (image.isPending) {
    const known = knownDimensionsByPath.get(path);
    const placeholderStyle: CSSProperties | undefined = known
      ? {
          aspectRatio: `${known.width} / ${known.height}`,
          width: `${Math.min(known.width, Math.round(384 * (known.width / known.height)))}px`,
        }
      : undefined;
    return (
      <span
        role="status"
        aria-label={alt ? `Loading ${alt}` : "Loading image"}
        style={placeholderStyle}
        className={cn(
          "relative my-2 block max-h-96 max-w-full overflow-hidden rounded-lg border border-border/70 bg-muted/30",
          !known && "h-48 w-80",
          className,
        )}
        data-citation-skip
      >
        <Skeleton className="size-full rounded-none motion-reduce:animate-none" />
        <span className="sr-only">Loading image…</span>
      </span>
    );
  }
  if (image.isError) {
    return (
      <span
        role="alert"
        className="my-2 flex items-start gap-2 rounded-lg border border-destructive-border bg-destructive-surface px-3 py-2 text-xs leading-5 text-destructive-surface-foreground"
        data-citation-skip
      >
        <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 break-words">
          Image could not be loaded: {errorMessage(image.error)}
        </span>
      </span>
    );
  }
  return (
    <img
      alt={alt ?? ""}
      title={title}
      src={localImageDataUrl(image.data)}
      width={image.data.width}
      height={image.data.height}
      decoding="async"
      {...{
        [LOCAL_IMAGE_PATH_ATTR]: path,
        [IMAGE_MEDIA_TYPE_ATTR]: image.data.mediaType,
      }}
      className={cn(MARKDOWN_IMAGE_CLASS_NAME, className)}
    />
  );
}
