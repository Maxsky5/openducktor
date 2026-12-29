import type { ResourceFile } from "@/platform/resource-files";
import { Callout } from "@/ui/callout";
import type { RunnerId } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { useLocalImageRunner } from "@openducktor/frontend-core/queries/local-image-runner";
import { memo, type ReactElement, useMemo } from "react";
import { useResourceFiles } from "@/platform/resource-files-context";
import { ImagePlaceholder, LoadedResourceImage } from "./host-image";
import { localImageRecyclingKey, localImageResourceQueryOptions } from "./local-image-query";

export type LocalHostImageProps = {
  /** Absolute local path on the host machine, such as `/tmp/shot.png`. */
  path: string;
  alt: string;
  /** The runner that owns this file when the image belongs to a session. */
  runnerId?: RunnerId | null | undefined;
  /** False while the image is away from the list viewport, so the image unmounts. */
  visible: boolean;
  onPress: (file: ResourceFile) => void;
  accessibilityHint: string;
};

/**
 * A local host image file rendered inside Markdown (for example `![Shot](/tmp/shot.png)`).
 * Reads bytes via `host.localImageRead` into a device cache file.
 */
export const LocalHostImage = memo(function LocalHostImage({
  path,
  alt,
  runnerId: explicitRunnerId,
  visible,
  onPress,
  accessibilityHint,
}: LocalHostImageProps): ReactElement {
  const { runnerId, reason } = useLocalImageRunner(explicitRunnerId);
  if (visible && reason !== null) {
    return <Callout tone="destructive" title="The image did not load." message={reason} />;
  }
  const recyclingKey = runnerId ? localImageRecyclingKey(runnerId, path) : `local-image:${path}`;
  if (!visible || !runnerId) {
    return <ImagePlaceholder alt={alt} loading={visible} recyclingKey={recyclingKey} />;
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

function LoadedLocalHostImage({
  runnerId,
  path,
  ...image
}: {
  runnerId: RunnerId;
  path: string;
  alt: string;
  recyclingKey: string;
  onPress: (file: ResourceFile) => void;
  accessibilityHint: string;
}): ReactElement {
  const { host } = useClientConnection();
  const files = useResourceFiles();
  const options = useMemo(
    () => localImageResourceQueryOptions(files, host, runnerId, path),
    [files, host, path, runnerId],
  );
  return (
    <LoadedResourceImage {...image} options={options} failureTitle="The image did not load." />
  );
}
