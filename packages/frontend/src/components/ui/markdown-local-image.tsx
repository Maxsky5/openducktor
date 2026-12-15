import type { RunnerId } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useEmbeddedRunnerId } from "@openducktor/frontend-core/queries/runners";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { type CSSProperties, type ReactElement, useContext } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  getKnownLocalImageDimensions,
  localImageQueryOptions,
  localImageUrl,
} from "@/state/queries/local-images";
import {
  IMAGE_MEDIA_TYPE_ATTR,
  LOCAL_IMAGE_PATH_ATTR,
  MARKDOWN_IMAGE_CLASS_NAME,
} from "./markdown-variants";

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
  const queryClient = useContext(QueryClientContext);
  // Prefer the session's owning runner when provided; fall back to the host's embedded runner.
  const embeddedRunnerId = useEmbeddedRunnerId();
  const runnerId = explicitRunnerId ?? embeddedRunnerId;
  const image = useQuery(localImageQueryOptions(runnerId, path));

  if (image.isPending) {
    const known = getKnownLocalImageDimensions(path);
    const placeholderStyle: CSSProperties | undefined = known
      ? {
          aspectRatio: `${known.width} / ${known.height}`,
          width: `min(100%, ${Math.min(known.width, Math.round(384 * (known.width / known.height)))}px)`,
        }
      : undefined;
    return (
      <span
        role="status"
        aria-label={alt ? `Loading ${alt}` : "Loading image"}
        style={placeholderStyle}
        className={cn(
          "relative my-2 block max-h-96 max-w-full overflow-hidden rounded-lg border border-border/70 bg-muted/30",
          !known && "h-48 w-full max-w-80",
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
  const src = localImageUrl(
    image.data,
    queryClient && runnerId ? { client: queryClient, runnerId, path } : undefined,
  );
  return (
    <img
      alt={alt ?? ""}
      title={title}
      src={src}
      width={image.data.width}
      height={image.data.height}
      decoding="sync"
      {...{
        [LOCAL_IMAGE_PATH_ATTR]: path,
        [IMAGE_MEDIA_TYPE_ATTR]: image.data.mediaType,
      }}
      className={cn(MARKDOWN_IMAGE_CLASS_NAME, className)}
    />
  );
}
