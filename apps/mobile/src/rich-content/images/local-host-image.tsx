import type { RunnerId } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useEmbeddedRunnerId } from "@openducktor/frontend-core/queries/runners";
import { useQuery } from "@tanstack/react-query";
import { memo, type ReactElement, useCallback, useMemo } from "react";
import { useResourceFiles } from "@/platform/resource-files-context";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { FittedImage } from "./fitted-image";
import { type HostImageFile, ImagePlaceholder } from "./host-image";
import { localImageRecyclingKey, localImageResourceQueryOptions } from "./local-image-query";

export type LocalHostImageProps = {
  /** Absolute local path on the host machine, such as `/tmp/shot.png`. */
  path: string;
  alt: string;
  /** Session runner that owns this file, or null/undefined to fall back to the embedded runner. */
  runnerId?: RunnerId | null | undefined;
  /** False while away from the list viewport so the device cache file can release. */
  visible?: boolean | undefined;
  onPress?: ((file: HostImageFile) => void) | undefined;
  accessibilityHint?: string | undefined;
};

/**
 * A local host image file rendered inside Markdown (for example `![Shot](/tmp/shot.png)`).
 * Reads bytes via `host.localImageRead` into a device cache file and releases them when offscreen.
 */
export const LocalHostImage = memo(function LocalHostImage({
  path,
  alt,
  runnerId: explicitRunnerId,
  visible = true,
  onPress,
  accessibilityHint,
}: LocalHostImageProps): ReactElement {
  const embeddedRunnerId = useEmbeddedRunnerId();
  const runnerId = explicitRunnerId ?? embeddedRunnerId;
  const recyclingKey = runnerId ? localImageRecyclingKey(runnerId, path) : `local-image:${path}`;
  if (!visible) {
    return <ImagePlaceholder alt={alt} loading={false} recyclingKey={recyclingKey} />;
  }
  if (runnerId === null) {
    return <ImagePlaceholder alt={alt} loading recyclingKey={recyclingKey} />;
  }
  return (
    <LoadedLocalHostImage
      runnerId={runnerId}
      path={path}
      alt={alt}
      recyclingKey={recyclingKey}
      onPress={onPress}
      accessibilityHint={accessibilityHint}
    />
  );
});

type LoadedLocalHostImageProps = {
  runnerId: RunnerId;
  path: string;
  alt: string;
  recyclingKey: string;
  onPress: ((file: HostImageFile) => void) | undefined;
  accessibilityHint: string | undefined;
};

function LoadedLocalHostImage({
  runnerId,
  path,
  alt,
  recyclingKey,
  onPress,
  accessibilityHint,
}: LoadedLocalHostImageProps): ReactElement {
  const { host } = useClientConnection();
  const files = useResourceFiles();
  const options = useMemo(
    () => localImageResourceQueryOptions(files, host, runnerId, path),
    [files, host, path, runnerId],
  );
  const query = useQuery(options);
  const file = query.data;
  const press = useCallback(() => {
    if (file !== undefined && onPress !== undefined) onPress(file);
  }, [file, onPress]);
  if (query.isError) {
    return (
      <Callout
        tone="destructive"
        title="The image did not load."
        message={errorMessage(query.error)}
        action={
          <Button label="Try Again" size="sm" variant="gray" onPress={() => void query.refetch()} />
        }
      />
    );
  }
  if (query.data === undefined) {
    return <ImagePlaceholder alt={alt} loading recyclingKey={recyclingKey} />;
  }
  return (
    <FittedImage
      uri={query.data.uri}
      recyclingKey={recyclingKey}
      alt={alt}
      cachePolicy="memory"
      onPress={onPress === undefined ? undefined : press}
      accessibilityHint={accessibilityHint}
    />
  );
}
