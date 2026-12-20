import type { RunnerId } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  resolveToolPartSession,
  sessionToolPartQueryKey,
  type ToolPartSession,
} from "@openducktor/frontend-core/queries/agent-session-tool-part";
import {
  areToolImageSourcesEqual,
  type DeferredToolImage,
  type LocalFileToolImage,
  type ToolImageSource,
} from "@openducktor/frontend-core/sessions/messages/tool-images";
import {
  type DeferredToolImageResolutionMap,
  useDeferredToolImages,
} from "@openducktor/frontend-core/sessions/messages/use-deferred-tool-images";
import { useRecyclingState } from "@shopify/flash-list";
import { useQueries, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Image } from "expo-image";
import { memo, type ReactElement, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { FlatList, type ListRenderItemInfo, View } from "react-native";
import Animated from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import type { ResourceFile } from "@/platform/resource-files";
import { useResourceFiles } from "@/platform/resource-files-context";
import type { ImageGalleryItem } from "@/rich-content/images/gallery-model";
import { knownAspectRatio } from "@/rich-content/images/image-aspect-ratio";
import { useOptionalImageGallery } from "@/rich-content/images/image-gallery-context";
import {
  localImageRecyclingKey,
  localImageResourceQueryOptions,
} from "@/rich-content/images/local-image-query";
import { useAppTheme } from "@/theme/app-theme-context";
import { sansWeight, SKELETON_PULSE } from "@/theme/tokens";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useEndlessAnimation } from "@/ui/use-endless-animation";
import { useToolPartSession, useTranscriptRows } from "../transcript-rows-context";
import { useRowVisible } from "../transcript-visibility";

const TILE_IMAGE_HEIGHT = 86;
const TILE_MIN_WIDTH = 92;
const TILE_MAX_WIDTH = 196;
const DEFAULT_TILE_WIDTH = 136;

type LocalResourceQueryResult = UseQueryResult<ResourceFile, Error>;

type LocalResourceTileState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly uri: string; readonly mediaType: string };

type LocalResourceTileMap = Readonly<Record<string, LocalResourceTileState>>;

const EMPTY_LOCAL_QUERIES: LocalResourceTileMap = {};
const EMPTY_LOCAL_QUERY_CONFIGS: readonly [] = [];

type ResolvedTile =
  | {
      kind: "loading";
      id: string;
      name: string;
      width: number;
      pending: boolean;
    }
  | {
      kind: "error";
      id: string;
      name: string;
      message: string;
      retrySource?: DeferredToolImage | undefined;
    }
  | {
      kind: "ready";
      id: string;
      name: string;
      uri: string;
      recyclingKey: string;
      width: number;
      subtitle?: string | undefined;
      mediaType?: string | undefined;
      unavailableLabel?: string | undefined;
    };

const tileWidthForRatio = (ratio: number | undefined): number => {
  if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) {
    return DEFAULT_TILE_WIDTH;
  }
  return Math.min(TILE_MAX_WIDTH, Math.max(TILE_MIN_WIDTH, Math.round(TILE_IMAGE_HEIGHT * ratio)));
};

const resolveMobileStripTile = (
  source: ToolImageSource,
  runnerId: RunnerId,
  visible: boolean,
  localQueryById: LocalResourceTileMap,
  deferredById: DeferredToolImageResolutionMap,
): ResolvedTile => {
  switch (source.kind) {
    case "unavailable":
      return { kind: "error", id: source.id, name: source.name, message: source.reason };
    case "data_uri":
      if (!visible) {
        return {
          kind: "loading",
          id: source.id,
          name: source.name,
          width: DEFAULT_TILE_WIDTH,
          pending: false,
        };
      }
      return {
        kind: "ready",
        id: source.id,
        name: source.name,
        uri: source.uri,
        recyclingKey: source.id,
        width: DEFAULT_TILE_WIDTH,
        subtitle: source.filePath,
        mediaType: source.mediaType,
        unavailableLabel: source.unavailableLabel,
      };
    case "deferred_tool_image": {
      if (!visible) {
        return {
          kind: "loading",
          id: source.id,
          name: source.name,
          width: DEFAULT_TILE_WIDTH,
          pending: false,
        };
      }
      const resolved = deferredById[source.id];
      if (resolved?.kind === "ready") {
        return {
          kind: "ready",
          id: source.id,
          name: source.name,
          uri: resolved.uri,
          recyclingKey: source.id,
          width: DEFAULT_TILE_WIDTH,
          mediaType: source.mediaType,
        };
      }
      if (resolved?.kind === "error") {
        return {
          kind: "error",
          id: source.id,
          name: source.name,
          message: resolved.message,
          retrySource: source,
        };
      }
      return {
        kind: "loading",
        id: source.id,
        name: source.name,
        width: DEFAULT_TILE_WIDTH,
        pending: false,
      };
    }
    case "local_file": {
      const recyclingKey = localImageRecyclingKey(runnerId, source.path);
      const width = tileWidthForRatio(knownAspectRatio(recyclingKey));
      if (source.pending || !visible) {
        return {
          kind: "loading",
          id: source.id,
          name: source.name,
          width,
          pending: source.pending,
        };
      }
      const query = localQueryById[source.id];
      if (query?.kind === "error") {
        return {
          kind: "error",
          id: source.id,
          name: source.name,
          message: query.message,
        };
      }
      if (query?.kind === "ready") {
        return {
          kind: "ready",
          id: source.id,
          name: source.name,
          uri: query.uri,
          recyclingKey,
          width,
          subtitle: source.path,
          mediaType: query.mediaType,
        };
      }
      return { kind: "loading", id: source.id, name: source.name, width, pending: false };
    }
  }
};

type ToolImageStripWithQueriesProps = {
  images: readonly ToolImageSource[];
  localSources: readonly LocalFileToolImage[];
  deferredSources: readonly DeferredToolImage[];
  runnerId: RunnerId;
  toolPartSession: ToolPartSession;
  visible: boolean;
  indented: boolean;
};

type ToolImageStripViewProps = {
  images: readonly ToolImageSource[];
  runnerId: RunnerId;
  visible: boolean;
  indented: boolean;
  localQueryById: LocalResourceTileMap;
  deferredById: DeferredToolImageResolutionMap;
  onRetryDeferred: (source: DeferredToolImage) => void;
};

type ReadyImageTileProps = {
  tile: Extract<ResolvedTile, { kind: "ready" }>;
  onPress: (tileId: string) => void;
};

function TileSkeleton(): ReactElement {
  const pulse = useEndlessAnimation(SKELETON_PULSE);
  return <Animated.View style={[styles.skeletonImage, pulse]} />;
}

export type ToolImageStripProps = {
  images: readonly ToolImageSource[];
  /** List row key used to gate image loads near the FlashList viewport. */
  rowKey: string;
  /** True inside the tool details screen where the strip is not inside a recycled FlashList row. */
  alwaysVisible?: boolean | undefined;
  /** Left indent (for example aligning under a tool run header). */
  indented?: boolean | undefined;
};

const areMobileImageStripPropsEqual = (
  previous: ToolImageStripProps,
  next: ToolImageStripProps,
): boolean =>
  previous.rowKey === next.rowKey &&
  previous.alwaysVisible === next.alwaysVisible &&
  previous.indented === next.indented &&
  areToolImageSourcesEqual(previous.images, next.images);

/**
 * Horizontal thumbnail strip for tool runs, tool calls, browser screenshots, and Computer Use
 * calls. Local host images write to device cache files and unload when scrolled away from the
 * viewport. Tapping any loaded tile opens the shared full-screen swipe/pinch-to-zoom gallery.
 */
export const ToolImageStrip = memo(function ToolImageStrip({
  images,
  rowKey,
  alwaysVisible = false,
  indented = false,
}: ToolImageStripProps): ReactElement | null {
  const { sessionRef, visibleRows } = useTranscriptRows();
  const toolPartSession = useToolPartSession();
  const rowVisible = useRowVisible(visibleRows, rowKey);
  const visible = alwaysVisible || rowVisible;

  const { localSources, deferredSources } = useMemo(() => {
    const local: LocalFileToolImage[] = [];
    const deferred: DeferredToolImage[] = [];
    for (const image of images) {
      if (image.kind === "local_file") local.push(image);
      else if (image.kind === "deferred_tool_image") deferred.push(image);
    }
    return { localSources: local, deferredSources: deferred };
  }, [images]);

  if (images.length === 0) return null;
  // Always keep the query wrapper mounted so appending local/deferred images never resets strip scroll.
  return (
    <ToolImageStripWithQueries
      images={images}
      localSources={localSources}
      deferredSources={deferredSources}
      runnerId={sessionRef.runnerId}
      toolPartSession={toolPartSession}
      visible={visible}
      indented={indented}
    />
  );
}, areMobileImageStripPropsEqual);

function ToolImageStripWithQueries({
  images,
  localSources,
  deferredSources,
  runnerId,
  toolPartSession,
  visible,
  indented,
}: ToolImageStripWithQueriesProps): ReactElement {
  const { host } = useClientConnection();
  const files = useResourceFiles();
  const queryClient = useQueryClient();
  const onRetryDeferred = useCallback(
    (source: DeferredToolImage) => {
      const queryKey = sessionToolPartQueryKey(
        resolveToolPartSession(toolPartSession, source.meta.sourceSession),
        source.meta,
      );
      void queryClient.refetchQueries({ queryKey, exact: true });
    },
    [queryClient, toolPartSession],
  );

  const localQueryConfigs = useMemo(() => {
    if (localSources.length === 0) return EMPTY_LOCAL_QUERY_CONFIGS;
    return localSources.map((source) => ({
      ...localImageResourceQueryOptions(files, host, runnerId, source.path),
      enabled: visible && !source.pending,
    }));
  }, [files, host, localSources, runnerId, visible]);

  const combineLocal = useCallback(
    (results: readonly LocalResourceQueryResult[]) => {
      if (localSources.length === 0) return EMPTY_LOCAL_QUERIES;
      const byId: Record<string, LocalResourceTileState> = {};
      for (let index = 0; index < localSources.length; index += 1) {
        const source = localSources[index];
        const query = results[index];
        if (!source || !query) continue;
        if (query.isError) {
          byId[source.id] = { kind: "error", message: errorMessage(query.error) };
        } else if (query.isSuccess) {
          byId[source.id] = {
            kind: "ready",
            uri: query.data.uri,
            mediaType: query.data.mediaType,
          };
        } else {
          byId[source.id] = { kind: "loading" };
        }
      }
      return byId;
    },
    [localSources],
  );

  const localQueryById = useQueries({ queries: localQueryConfigs, combine: combineLocal });
  const deferredById = useDeferredToolImages(
    deferredSources,
    visible && deferredSources.length > 0,
    toolPartSession,
  );

  return (
    <ToolImageStripView
      images={images}
      runnerId={runnerId}
      visible={visible}
      indented={indented}
      localQueryById={localQueryById}
      deferredById={deferredById}
      onRetryDeferred={onRetryDeferred}
    />
  );
}

const tileKeyExtractor = (tile: ResolvedTile): string => tile.id;

function ToolImageStripView({
  images,
  runnerId,
  visible,
  indented,
  localQueryById,
  deferredById,
  onRetryDeferred,
}: ToolImageStripViewProps): ReactElement {
  const { desktop } = useAppTheme();
  const gallery = useOptionalImageGallery();

  const resolvedTiles = useMemo<ResolvedTile[]>(
    () =>
      images.map((source) =>
        resolveMobileStripTile(source, runnerId, visible, localQueryById, deferredById),
      ),
    [deferredById, images, localQueryById, runnerId, visible],
  );

  const resolvedTilesRef = useRef(resolvedTiles);
  useLayoutEffect(() => {
    resolvedTilesRef.current = resolvedTiles;
  }, [resolvedTiles]);

  // Build gallery items lazily on tap so idle transcript rows do not hold extra gallery arrays.
  const openTile = useCallback(
    (tileId: string) => {
      if (!gallery) return;
      const items: ImageGalleryItem[] = [];
      let targetIndex = 0;
      for (const tile of resolvedTilesRef.current) {
        if (tile.kind !== "ready") continue;
        if (tile.id === tileId) targetIndex = items.length;
        items.push({
          id: tile.id,
          uri: tile.uri,
          title: tile.name,
          subtitle: tile.subtitle,
          mediaType: tile.mediaType,
          unavailableLabel: tile.unavailableLabel,
        });
      }
      if (items.length > 0) gallery.openGallery(items, targetIndex);
    },
    [gallery],
  );

  const renderTile = useCallback(
    ({ item: tile }: ListRenderItemInfo<ResolvedTile>): ReactElement => {
      if (tile.kind === "loading") {
        return (
          <View
            accessible
            accessibilityLabel={tile.pending ? `Reading ${tile.name}` : `Loading ${tile.name}`}
            accessibilityState={{ busy: true }}
            style={[styles.tile, { width: tile.width }]}
          >
            {visible ? <TileSkeleton /> : <View style={styles.skeletonImage} />}
          </View>
        );
      }

      if (tile.kind === "error") {
        const retrySource = tile.retrySource;
        const content = (
          <>
            <View style={styles.errorHeader}>
              <Icon
                name="triangle-alert"
                size={12}
                colorValue={desktop.destructiveSurfaceForeground}
              />
              <Text numberOfLines={1} style={styles.errorTitle}>
                {tile.name}
              </Text>
            </View>
            <Text numberOfLines={retrySource ? 2 : 3} style={styles.errorMessage}>
              {tile.message}
            </Text>
            {retrySource ? <Text style={styles.retryAction}>Tap to retry</Text> : null}
          </>
        );
        if (retrySource) {
          return (
            <Touchable
              feedback="scale"
              onPress={() => onRetryDeferred(retrySource)}
              accessibilityRole="button"
              accessibilityLabel={`Retry ${tile.name}`}
              accessibilityHint="Retries loading this image."
              style={styles.errorTile}
            >
              {content}
            </Touchable>
          );
        }
        return (
          <View accessibilityRole="alert" style={styles.errorTile}>
            {content}
          </View>
        );
      }

      return <ReadyImageTile tile={tile} onPress={openTile} />;
    },
    [desktop.destructiveSurfaceForeground, onRetryDeferred, openTile, visible],
  );

  return (
    <View style={indented ? styles.indented : styles.container}>
      <FlatList
        horizontal
        data={resolvedTiles}
        keyExtractor={tileKeyExtractor}
        renderItem={renderTile}
        nestedScrollEnabled
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.track}
      />
    </View>
  );
}

const ReadyImageTile = memo(function ReadyImageTile({
  tile,
  onPress,
}: ReadyImageTileProps): ReactElement {
  const { desktop } = useAppTheme();
  const source = useMemo(() => ({ uri: tile.uri }), [tile.uri]);
  const [failed, setFailed] = useRecyclingState(false, [tile.uri]);
  const cachePolicy = tile.uri.startsWith("data:") ? "none" : "memory";
  if (failed) {
    return (
      <View accessibilityRole="alert" style={styles.errorTile}>
        <View style={styles.errorHeader}>
          <Icon name="triangle-alert" size={12} colorValue={desktop.destructiveSurfaceForeground} />
          <Text numberOfLines={1} style={styles.errorTitle}>
            {tile.name}
          </Text>
        </View>
        <Text numberOfLines={3} style={styles.errorMessage}>
          {tile.unavailableLabel ?? "Image preview unavailable."}
        </Text>
      </View>
    );
  }
  return (
    <Touchable
      feedback="scale"
      onPress={() => onPress(tile.id)}
      accessibilityRole="imagebutton"
      accessibilityLabel={`Open ${tile.name}`}
      accessibilityHint="Opens the full-screen image gallery."
      style={[styles.tile, { width: tile.width }]}
    >
      <View style={styles.imageBox}>
        <Image
          source={source}
          recyclingKey={tile.recyclingKey}
          contentFit="cover"
          contentPosition="top"
          cachePolicy={cachePolicy}
          onError={() => setFailed(true)}
          style={styles.image}
        />
      </View>
    </Touchable>
  );
});

const styles = StyleSheet.create((theme) => ({
  container: {
    marginTop: theme.space.xs,
  },
  indented: {
    marginTop: theme.space.xs,
    paddingLeft: theme.space.xs + 14,
  },
  track: {
    gap: theme.space.sm,
    paddingVertical: 2,
    paddingRight: theme.space.xs,
  },
  tile: {
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.raised,
    overflow: "hidden",
  },
  imageBox: {
    height: TILE_IMAGE_HEIGHT,
    width: "100%",
    backgroundColor: theme.colors.insetFill,
  },
  image: {
    width: "100%",
    height: "100%",
  },
  skeletonImage: {
    height: TILE_IMAGE_HEIGHT,
    width: "100%",
    backgroundColor: theme.desktop.muted,
  },
  errorTile: {
    width: 164,
    height: TILE_IMAGE_HEIGHT,
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.destructiveBorder,
    backgroundColor: theme.desktop.destructiveSurface,
    padding: theme.space.sm,
    gap: 4,
  },
  errorHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  errorTitle: {
    ...sansWeight("medium"),
    fontSize: 11.5,
    lineHeight: 15,
    color: theme.desktop.destructiveSurfaceForeground,
    flexShrink: 1,
  },
  errorMessage: {
    ...sansWeight("regular"),
    fontSize: 11,
    lineHeight: 15,
    color: theme.desktop.destructiveSurfaceForeground,
  },
  retryAction: {
    ...sansWeight("semibold"),
    fontSize: 11,
    lineHeight: 14,
    color: theme.desktop.destructiveSurfaceForeground,
  },
}));
