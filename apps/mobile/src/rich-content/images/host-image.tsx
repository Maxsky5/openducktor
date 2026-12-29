import { type TaskAssetRenderContext, taskAssetRenderContextSchema } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useQuery } from "@tanstack/react-query";
import { memo, type ReactElement, useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { sansWeight } from "@/theme/tokens";
import { useActiveSession } from "@/host-session/active-session-context";
import { type ResourceFile, resourceFileQueryOptions } from "@/platform/resource-files";
import { useResourceFiles } from "@/platform/resource-files-context";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { FittedImage } from "./fitted-image";
import { knownAspectRatio, MAX_IMAGE_HEIGHT } from "./image-aspect-ratio";
import type { TaskImageContext } from "./image-source";

export type HostImageProps = {
  /** The asset ID of an `odt-asset:<assetId>` reference. */
  assetId: string;
  context: TaskImageContext;
  alt: string;
  /**
   * False while the image is away from the list viewport. The image then unmounts, which ends a
   * read that still runs, and a placeholder keeps the image height. The device file stays for the
   * inactive time of the query cache.
   */
  visible: boolean;
  /** Opens the loaded image file, such as in the gallery. */
  onPress: (file: ResourceFile) => void;
  /** Says what a press does, such as "Opens the full-screen image gallery." */
  accessibilityHint: string;
};

/**
 * A task description image from the host. The host bytes go to a device cache file, never to
 * JavaScript memory.
 */
export const HostImage = memo(function HostImage({
  assetId,
  context,
  alt,
  visible,
  onPress,
  accessibilityHint,
}: HostImageProps): ReactElement {
  const { workspaceId, taskId } = context;
  const renderContext = useMemo(() => {
    const parsed = taskAssetRenderContextSchema.safeParse({
      workspaceId,
      taskId,
      scope: "description",
      assetId,
    });
    return parsed.success ? parsed.data : null;
  }, [assetId, taskId, workspaceId]);
  if (renderContext === null) {
    return (
      <Callout
        tone="warning"
        title="The image did not show."
        message="The task image reference is not valid."
      />
    );
  }
  return visible ? (
    <LoadedHostImage
      renderContext={renderContext}
      alt={alt}
      onPress={onPress}
      accessibilityHint={accessibilityHint}
    />
  ) : (
    <ImagePlaceholder alt={alt} loading={false} recyclingKey={assetId} />
  );
});

/** The mounted read of one task image. */
function LoadedHostImage({
  renderContext,
  ...image
}: Pick<HostImageProps, "alt" | "onPress" | "accessibilityHint"> & {
  renderContext: TaskAssetRenderContext;
}): ReactElement {
  const { resources } = useActiveSession();
  const files = useResourceFiles();
  const { workspaceId, taskId, assetId } = renderContext;
  const options = useMemo(
    () =>
      resourceFileQueryOptions(files, ["task-asset", workspaceId, taskId, assetId], (signal) =>
        resources.readTaskAsset(renderContext, signal),
      ),
    [assetId, files, resources, renderContext, taskId, workspaceId],
  );
  return (
    <LoadedResourceImage
      {...image}
      options={options}
      recyclingKey={assetId}
      failureTitle="The image did not load."
    />
  );
}

/** An image that a query reads into a device file, with its loading and failure states. */
export function LoadedResourceImage({
  options,
  recyclingKey,
  failureTitle,
  alt,
  onPress,
  accessibilityHint,
}: Pick<HostImageProps, "alt" | "onPress" | "accessibilityHint"> & {
  options: ReturnType<typeof resourceFileQueryOptions>;
  /** The `FittedImage` key of the image. */
  recyclingKey: string;
  failureTitle: string;
}): ReactElement {
  const query = useQuery(options);
  const file = query.data;
  const press = useCallback(() => {
    if (file !== undefined) onPress(file);
  }, [file, onPress]);
  if (query.isError) {
    return (
      <Callout
        tone="destructive"
        title={failureTitle}
        message={errorMessage(query.error)}
        action={
          <Button label="Try Again" size="sm" variant="gray" onPress={() => void query.refetch()} />
        }
      />
    );
  }
  if (file === undefined) return <ImagePlaceholder alt={alt} loading recyclingKey={recyclingKey} />;
  if (!file.mediaType.startsWith("image/")) {
    return (
      <Callout
        tone="destructive"
        title="The image did not show."
        message={`The host sent a ${file.mediaType} file, not an image.`}
      />
    );
  }
  return (
    <FittedImage
      uri={file.uri}
      recyclingKey={recyclingKey}
      alt={alt}
      cachePolicy="memory"
      onPress={press}
      accessibilityHint={accessibilityHint}
    />
  );
}

/**
 * The space of an image that has not loaded, as the desktop task image placeholder: an outlined
 * `bg-muted/30` box with "Loading image…". An image that showed before keeps its height.
 */
export function ImagePlaceholder({
  alt,
  loading,
  recyclingKey,
}: {
  alt: string;
  loading: boolean;
  /** The `FittedImage` key of the image, so its known aspect ratio sizes the placeholder. */
  recyclingKey: string;
}): ReactElement {
  const ratio = knownAspectRatio(recyclingKey);
  return (
    <View
      style={
        ratio === undefined
          ? styles.placeholder
          : [styles.placeholder, styles.sized, { aspectRatio: ratio }]
      }
      accessible
      accessibilityLabel={alt.length > 0 ? alt : "Image"}
      accessibilityState={{ busy: loading }}
    >
      {loading ? (
        <Text style={styles.loading} accessibilityElementsHidden>
          Loading image…
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  placeholder: {
    height: 180,
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.colors.insetFill,
  },
  loading: {
    ...sansWeight("regular"),
    fontSize: 14,
    lineHeight: 20,
    color: theme.desktop.mutedForeground,
  },
  sized: {
    height: undefined,
    width: "100%",
    maxHeight: MAX_IMAGE_HEIGHT,
  },
}));
