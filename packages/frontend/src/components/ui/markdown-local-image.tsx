import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useEmbeddedRunnerId } from "@openducktor/frontend-core/queries/runners";
import { localImageDataUrl, localImageQueryOptions } from "@/state/queries/local-images";

/** A Markdown image of a host file, such as `![Shot](/tmp/shot.png)` in an agent reply. */
export function MarkdownLocalImage({
  path,
  alt,
  title,
  className,
}: {
  path: string;
  alt?: string | undefined;
  title?: string | undefined;
  className?: string | undefined;
}): ReactElement {
  // A Markdown file path names a file on the computer of the host, so its runner reads it.
  const runnerId = useEmbeddedRunnerId();
  const image = useQuery(localImageQueryOptions(runnerId, path));
  if (image.isPending) {
    return (
      <span className="text-sm text-muted-foreground" data-citation-skip>
        Loading image…
      </span>
    );
  }
  if (image.isError) {
    return (
      <span role="alert" className="text-sm text-destructive" data-citation-skip>
        Image could not be loaded: {errorMessage(image.error)}
      </span>
    );
  }
  return (
    <img alt={alt ?? ""} title={title} src={localImageDataUrl(image.data)} className={className} />
  );
}
