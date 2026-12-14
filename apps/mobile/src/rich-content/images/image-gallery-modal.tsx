import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { Image } from "expo-image";
import { memo, type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  useWindowDimensions,
  View,
} from "react-native";
import {
  GestureDetector,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from "react-native-gesture-handler";
import Animated, {
  Extrapolation,
  interpolate,
  type SharedValue,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { scheduleOnRN } from "react-native-worklets";
import { useFeedbackStore } from "@/app-shell/app-services";
import { writeDataUri } from "@/platform/resource-files";
import { useResourceFiles } from "@/platform/resource-files-context";
import { useAppTheme } from "@/theme/app-theme-context";
import { motion, sansWeight } from "@/theme/tokens";
import { Icon } from "@/ui/icon";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { ModalWindow } from "@/ui/modal-window";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import {
  clampGalleryIndex,
  clampPanOffset,
  clampZoomScale,
  filmstripScrollOffset,
  GALLERY_MAX_ZOOM,
  GALLERY_MIN_ZOOM,
  GALLERY_ZOOM_THRESHOLD,
  galleryCounterLabel,
  type ImageGalleryItem,
  type ImageGallerySession,
  nextDoubleTapScale,
  shouldDismissOnVerticalDrag,
} from "./gallery-model";
import { type ImageAction, useImageActions } from "./use-image-actions";

const FILMSTRIP_THUMB_WIDTH = 56;
const imageCachePolicyForUri = (uri: string): "none" | "memory" =>
  uri.startsWith("data:") ? "none" : "memory";

export type ImageGalleryModalProps = {
  session: ImageGallerySession | null;
  onClose: () => void;
};

type ImageGalleryContentProps = {
  session: ImageGallerySession;
  onClose: () => void;
};

type GalleryFilmstripThumbProps = {
  item: ImageGalleryItem;
  index: number;
  total: number;
  selected: boolean;
  onSelect: (index: number) => void;
};

type ZoomableGallerySlideProps = {
  item: ImageGalleryItem;
  isActive: boolean;
  isZoomed: boolean;
  width: number;
  height: number;
  dismissProgress: SharedValue<number>;
  onZoomedChange: (zoomed: boolean) => void;
  onDismiss: () => void;
};

export function ImageGalleryModal({ session, onClose }: ImageGalleryModalProps): ReactElement {
  const ios = Platform.OS === "ios";
  return (
    <ModalWindow
      visible={session !== null}
      separateIOSWindow
      transparent={!ios}
      statusBarTranslucent
      navigationBarTranslucent
      animationType="fade"
      onRequestClose={onClose}
    >
      {session ? (
        <ImageGalleryContent key={session.id} session={session} onClose={onClose} />
      ) : null}
    </ModalWindow>
  );
}

const galleryItemKey = (item: ImageGalleryItem): string => item.id;
const galleryPagerKey = (item: ImageGalleryItem): string => `${item.id}:${item.uri}`;

function useGalleryFileActions(activeItem: ImageGalleryItem | null) {
  const files = useResourceFiles();
  const { feedback } = useFeedbackStore();
  const { action, copy, share } = useImageActions();
  const [preparingAction, setPreparingAction] = useState<ImageAction | null>(null);
  const busyAction = preparingAction ?? action;
  const mountedRef = useRef(true);
  const materializedRef = useRef<Map<string, { uri: string; mediaType: string }>>(new Map());

  // Clean up any temporary cache files written for data-URI copy/share when closing.
  useEffect(() => {
    mountedRef.current = true;
    const cache = materializedRef.current;
    return () => {
      mountedRef.current = false;
      for (const entry of cache.values()) {
        files.remove(entry.uri);
      }
      cache.clear();
    };
  }, [files]);

  const resolveDeviceFile = useCallback(
    async (item: ImageGalleryItem): Promise<{ uri: string; mediaType?: string } | null> => {
      if (item.uri.startsWith("file:")) {
        return item.mediaType ? { uri: item.uri, mediaType: item.mediaType } : { uri: item.uri };
      }
      if (!item.uri.startsWith("data:")) return null;
      const existing = materializedRef.current.get(item.uri);
      if (existing) return existing;
      try {
        const saved = await writeDataUri(files, item.uri);
        if (!saved) {
          if (mountedRef.current) {
            feedback.show("error", "The image cannot be read.", {
              description: "Its data URI is not valid.",
            });
          }
          return null;
        }
        if (!mountedRef.current) {
          files.remove(saved.uri);
          return null;
        }
        const cached = materializedRef.current.get(item.uri);
        if (cached) {
          files.remove(saved.uri);
          return cached;
        }
        materializedRef.current.set(item.uri, saved);
        return saved;
      } catch (cause) {
        if (mountedRef.current) {
          feedback.show("error", "The image could not be prepared.", {
            description: errorMessage(cause),
          });
        }
        return null;
      }
    },
    [feedback, files],
  );

  const runAction = useCallback(
    (
      kind: ImageAction,
      perform: (file: { uri: string; mediaType?: string }, item: ImageGalleryItem) => Promise<void>,
    ): Promise<void> => {
      if (!activeItem || busyAction !== null) return Promise.resolve();
      const targetItem = activeItem;
      setPreparingAction(kind);
      return resolveDeviceFile(targetItem)
        .then((file) => {
          if (!mountedRef.current || !file) return;
          return perform(file, targetItem);
        })
        .finally(() => {
          if (mountedRef.current) setPreparingAction(null);
        });
    },
    [activeItem, busyAction, resolveDeviceFile],
  );

  const handleCopy = useCallback(
    () => runAction("copy", (file) => copy(file.uri)),
    [copy, runAction],
  );

  const handleShare = useCallback(
    () =>
      runAction("share", (file, item) =>
        share(file.uri, item.title, file.mediaType ?? item.mediaType),
      ),
    [runAction, share],
  );

  const canActOnActive =
    activeItem !== null &&
    (activeItem.uri.startsWith("file:") || activeItem.uri.startsWith("data:"));

  return { busyAction, canActOnActive, handleCopy, handleShare };
}

type GalleryHeaderProps = {
  activeItem: ImageGalleryItem | null;
  counterLabel: string | null;
  paddingTop: number;
  chromeStyle: ReturnType<typeof useAnimatedStyle>;
  onClose: () => void;
};

function GalleryHeader({
  activeItem,
  counterLabel,
  paddingTop,
  chromeStyle,
  onClose,
}: GalleryHeaderProps): ReactElement {
  const { desktop } = useAppTheme();
  const { busyAction, canActOnActive, handleCopy, handleShare } = useGalleryFileActions(activeItem);

  return (
    <Animated.View style={[styles.header, { paddingTop }, chromeStyle]}>
      <Touchable
        feedback="opacity"
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close gallery"
        style={styles.iconButton}
      >
        <Icon name="x" size={20} colorValue={desktop.foreground} />
      </Touchable>

      <View style={styles.titleBlock}>
        <View style={styles.titleRow}>
          <Text numberOfLines={1} style={styles.title}>
            {activeItem?.title ?? "Image"}
          </Text>
          {counterLabel ? (
            <View style={styles.counterBadge}>
              <Text style={styles.counterText}>{counterLabel}</Text>
            </View>
          ) : null}
        </View>
        {activeItem?.subtitle ? (
          <Text numberOfLines={1} ellipsizeMode="middle" style={styles.subtitle}>
            {activeItem.subtitle}
          </Text>
        ) : null}
      </View>

      <View style={styles.actions}>
        {canActOnActive ? (
          <>
            <Touchable
              feedback="opacity"
              disabled={busyAction !== null}
              onPress={() => void handleCopy()}
              accessibilityRole="button"
              accessibilityLabel="Copy image"
              accessibilityState={{ busy: busyAction === "copy" }}
              style={styles.iconButton}
            >
              {busyAction === "copy" ? (
                <LoaderSpinner size={16} color={desktop.foreground} />
              ) : (
                <Icon name="copy" size={18} colorValue={desktop.foreground} />
              )}
            </Touchable>
            <Touchable
              feedback="opacity"
              disabled={busyAction !== null}
              onPress={() => void handleShare()}
              accessibilityRole="button"
              accessibilityLabel="Share image"
              accessibilityState={{ busy: busyAction === "share" }}
              style={styles.iconButton}
            >
              {busyAction === "share" ? (
                <LoaderSpinner size={16} color={desktop.foreground} />
              ) : (
                <Icon name="share" size={18} colorValue={desktop.foreground} />
              )}
            </Touchable>
          </>
        ) : null}
      </View>
    </Animated.View>
  );
}

type GalleryFilmstripProps = {
  items: readonly ImageGalleryItem[];
  activeIndex: number;
  viewportWidth: number;
  paddingBottom: number;
  reducedMotion: boolean;
  chromeStyle: ReturnType<typeof useAnimatedStyle>;
  onSelect: (index: number) => void;
};

function GalleryFilmstrip({
  items,
  activeIndex,
  viewportWidth,
  paddingBottom,
  reducedMotion,
  chromeStyle,
  onSelect,
}: GalleryFilmstripProps): ReactElement {
  const { space } = useAppTheme();
  const filmstripRef = useRef<FlatList<ImageGalleryItem>>(null);
  const didInitialScrollRef = useRef(false);

  const scrollFilmstrip = useCallback(
    (index: number, animated: boolean) => {
      if (viewportWidth <= 0) return;
      const offset = filmstripScrollOffset({
        activeIndex: index,
        itemCount: items.length,
        thumbWidth: FILMSTRIP_THUMB_WIDTH,
        gap: space.sm,
        paddingHorizontal: space.md,
        viewportWidth,
      });
      filmstripRef.current?.scrollToOffset({ offset, animated });
    },
    [items.length, space.md, space.sm, viewportWidth],
  );

  // Keep the active thumbnail centered in the filmstrip as the user swipes, taps, or rotates.
  useEffect(() => {
    if (!didInitialScrollRef.current) return;
    scrollFilmstrip(activeIndex, !reducedMotion);
  }, [activeIndex, reducedMotion, scrollFilmstrip]);

  const handleContentSizeChange = useCallback(() => {
    if (didInitialScrollRef.current) return;
    didInitialScrollRef.current = true;
    scrollFilmstrip(activeIndex, false);
  }, [activeIndex, scrollFilmstrip]);

  const getItemLayout = useCallback(
    (_data: ArrayLike<ImageGalleryItem> | null | undefined, index: number) => ({
      length: FILMSTRIP_THUMB_WIDTH + space.sm,
      offset: space.md + index * (FILMSTRIP_THUMB_WIDTH + space.sm),
      index,
    }),
    [space.md, space.sm],
  );

  const renderThumb = useCallback(
    ({ item, index }: ListRenderItemInfo<ImageGalleryItem>): ReactElement => (
      <GalleryFilmstripThumb
        item={item}
        index={index}
        total={items.length}
        selected={index === activeIndex}
        onSelect={onSelect}
      />
    ),
    [activeIndex, items.length, onSelect],
  );

  return (
    <Animated.View style={[styles.filmstripContainer, { paddingBottom }, chromeStyle]}>
      <FlatList
        ref={filmstripRef}
        horizontal
        data={items}
        keyExtractor={galleryItemKey}
        renderItem={renderThumb}
        getItemLayout={getItemLayout}
        extraData={activeIndex}
        showsHorizontalScrollIndicator={false}
        onContentSizeChange={handleContentSizeChange}
        contentContainerStyle={styles.filmstripTrack}
      />
    </Animated.View>
  );
}

function ImageGalleryContent({ session, onClose }: ImageGalleryContentProps): ReactElement {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const reducedMotion = useReducedMotion();

  const items = session.items;
  const initialIndex = clampGalleryIndex(session.initialIndex, items.length);
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const [isZoomed, setIsZoomed] = useState(false);
  const pagerRef = useRef<FlatList<ImageGalleryItem>>(null);
  const lastAlignedWidthRef = useRef(0);
  const dismissProgress = useSharedValue(0);

  const clampedIndex = clampGalleryIndex(activeIndex, items.length);
  const activeItem = items[clampedIndex] ?? null;
  const hasMultiple = items.length > 1;
  const counterLabel = galleryCounterLabel(clampedIndex, items.length);

  // Align the pager once children finish measuring on open and after viewport rotation.
  const alignPagerIfNeeded = useCallback(
    (contentWidth: number) => {
      const expectedWidth = items.length * width;
      if (width <= 0 || expectedWidth <= 0 || contentWidth < expectedWidth - 1) return;
      if (lastAlignedWidthRef.current === width) return;
      lastAlignedWidthRef.current = width;
      pagerRef.current?.scrollToOffset({ offset: clampedIndex * width, animated: false });
    },
    [clampedIndex, items.length, width],
  );

  const selectSlide = useCallback(
    (nextIndex: number) => {
      const target = clampGalleryIndex(nextIndex, items.length);
      setActiveIndex(target);
      setIsZoomed(false);
      pagerRef.current?.scrollToOffset({ offset: target * width, animated: !reducedMotion });
    },
    [items.length, reducedMotion, width],
  );

  const handleMomentumEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (width <= 0) return;
      const index = clampGalleryIndex(
        Math.round(event.nativeEvent.contentOffset.x / width),
        items.length,
      );
      if (index !== activeIndex) {
        setActiveIndex(index);
        setIsZoomed(false);
      }
    },
    [activeIndex, items.length, width],
  );

  const chromeStyle = useAnimatedStyle(() => ({
    opacity: interpolate(dismissProgress.get(), [0, 1], [1, 0.25], Extrapolation.CLAMP),
  }));

  const stageHeight = Math.max(240, height - insets.top - insets.bottom - (hasMultiple ? 156 : 84));

  const getPagerLayout = useCallback(
    (_data: ArrayLike<ImageGalleryItem> | null | undefined, index: number) => ({
      length: width,
      offset: width * index,
      index,
    }),
    [width],
  );

  const renderSlide = useCallback(
    ({ item, index }: ListRenderItemInfo<ImageGalleryItem>): ReactElement =>
      // Mount only the active slide and its immediate neighbors to bound native memory and gestures.
      Math.abs(index - clampedIndex) <= 1 ? (
        <ZoomableGallerySlide
          item={item}
          isActive={index === clampedIndex}
          isZoomed={isZoomed && index === clampedIndex}
          width={width}
          height={stageHeight}
          dismissProgress={dismissProgress}
          onZoomedChange={setIsZoomed}
          onDismiss={onClose}
        />
      ) : (
        <View style={[styles.slide, { width, height: stageHeight }]} />
      ),
    [clampedIndex, dismissProgress, isZoomed, onClose, stageHeight, width],
  );

  const pagerExtraData = useMemo(
    () => ({ clampedIndex, isZoomed, width, stageHeight }),
    [clampedIndex, isZoomed, stageHeight, width],
  );

  return (
    <View style={styles.root}>
      <GalleryHeader
        activeItem={activeItem}
        counterLabel={counterLabel}
        paddingTop={insets.top + 8}
        chromeStyle={chromeStyle}
        onClose={onClose}
      />

      <FlatList
        ref={pagerRef}
        horizontal
        pagingEnabled
        data={items}
        keyExtractor={galleryPagerKey}
        renderItem={renderSlide}
        getItemLayout={getPagerLayout}
        initialScrollIndex={items.length > 0 ? initialIndex : undefined}
        extraData={pagerExtraData}
        windowSize={3}
        initialNumToRender={3}
        maxToRenderPerBatch={3}
        scrollEnabled={!isZoomed}
        showsHorizontalScrollIndicator={false}
        onContentSizeChange={alignPagerIfNeeded}
        onMomentumScrollEnd={handleMomentumEnd}
        style={styles.pager}
      />

      {hasMultiple ? (
        <GalleryFilmstrip
          items={items}
          activeIndex={clampedIndex}
          viewportWidth={width}
          paddingBottom={insets.bottom + 10}
          reducedMotion={reducedMotion}
          chromeStyle={chromeStyle}
          onSelect={selectSlide}
        />
      ) : (
        <View style={{ height: insets.bottom }} />
      )}
    </View>
  );
}

const GalleryFilmstripThumb = memo(function GalleryFilmstripThumb({
  item,
  index,
  total,
  selected,
  onSelect,
}: GalleryFilmstripThumbProps): ReactElement {
  const source = useMemo(() => ({ uri: item.uri }), [item.uri]);
  styles.useVariants({ selected });
  return (
    <Touchable
      feedback="opacity"
      onPress={() => onSelect(index)}
      accessibilityRole="button"
      accessibilityLabel={`View ${item.title} (${index + 1} of ${total})`}
      accessibilityState={{ selected }}
      style={styles.thumbFrame}
    >
      <Image
        source={source}
        contentFit="cover"
        cachePolicy={imageCachePolicyForUri(item.uri)}
        style={styles.thumbImage}
      />
    </Touchable>
  );
});

const ZoomableGallerySlide = memo(function ZoomableGallerySlide({
  item,
  isActive,
  isZoomed,
  width,
  height,
  dismissProgress,
  onZoomedChange,
  onDismiss,
}: ZoomableGallerySlideProps): ReactElement {
  const reducedMotion = useReducedMotion();
  const [loadFailed, setLoadFailed] = useState(false);
  const scale = useSharedValue(GALLERY_MIN_ZOOM);
  const savedScale = useSharedValue(GALLERY_MIN_ZOOM);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedX = useSharedValue(0);
  const savedY = useSharedValue(0);
  const dismissY = useSharedValue(0);
  const reportedZoomed = useSharedValue(false);

  const source = useMemo(() => ({ uri: item.uri }), [item.uri]);

  useEffect(() => {
    if (isActive) return;
    scale.set(GALLERY_MIN_ZOOM);
    savedScale.set(GALLERY_MIN_ZOOM);
    translateX.set(0);
    translateY.set(0);
    savedX.set(0);
    savedY.set(0);
    dismissY.set(0);
    reportedZoomed.set(false);
  }, [
    dismissY,
    isActive,
    reportedZoomed,
    savedScale,
    savedX,
    savedY,
    scale,
    translateX,
    translateY,
  ]);

  const pinch = usePinchGesture({
    enabled: isActive,
    onActivate: () => {
      savedScale.set(scale.get());
    },
    onUpdate: (event) => {
      const next = Math.min(
        GALLERY_MAX_ZOOM,
        Math.max(GALLERY_MIN_ZOOM * 0.75, savedScale.get() * event.scale),
      );
      scale.set(next);
      const zoomedNow = next > GALLERY_ZOOM_THRESHOLD;
      if (zoomedNow !== reportedZoomed.get()) {
        reportedZoomed.set(zoomedNow);
        scheduleOnRN(onZoomedChange, zoomedNow);
      }
    },
    onDeactivate: () => {
      const clamped = clampZoomScale(scale.get());
      savedScale.set(clamped);
      const animate = (target: number) =>
        reducedMotion ? target : withSpring(target, motion.settle);
      scale.set(animate(clamped));
      if (clamped <= GALLERY_ZOOM_THRESHOLD) {
        savedX.set(0);
        savedY.set(0);
        translateX.set(animate(0));
        translateY.set(animate(0));
        if (reportedZoomed.get()) {
          reportedZoomed.set(false);
          scheduleOnRN(onZoomedChange, false);
        }
      } else {
        const nextX = clampPanOffset(translateX.get(), clamped, width);
        const nextY = clampPanOffset(translateY.get(), clamped, height);
        savedX.set(nextX);
        savedY.set(nextY);
        translateX.set(animate(nextX));
        translateY.set(animate(nextY));
      }
    },
  });

  const zoomPan = usePanGesture({
    enabled: isActive && isZoomed,
    onActivate: () => {
      savedX.set(translateX.get());
      savedY.set(translateY.get());
    },
    onUpdate: (event) => {
      const currentScale = scale.get();
      translateX.set(clampPanOffset(savedX.get() + event.translationX, currentScale, width));
      translateY.set(clampPanOffset(savedY.get() + event.translationY, currentScale, height));
    },
    onDeactivate: () => {
      savedX.set(translateX.get());
      savedY.set(translateY.get());
    },
  });

  const dismissPan = usePanGesture({
    enabled: isActive && !isZoomed,
    activeOffsetY: 16,
    failOffsetX: [-12, 12],
    onUpdate: (event) => {
      const dragY = Math.max(0, event.translationY);
      dismissY.set(dragY);
      dismissProgress.set(Math.min(1, dragY / 220));
    },
    onDeactivate: (event) => {
      const dragY = Math.max(0, event.translationY);
      if (shouldDismissOnVerticalDrag(dragY, event.velocityY)) {
        scheduleOnRN(onDismiss);
        return;
      }
      const reset = (target: number) =>
        reducedMotion ? target : withSpring(target, motion.settle);
      dismissY.set(reset(0));
      dismissProgress.set(reset(0));
    },
  });

  const doubleTap = useTapGesture({
    enabled: isActive,
    numberOfTaps: 2,
    onActivate: () => {
      const targetScale = nextDoubleTapScale(scale.get());
      const animate = (target: number) =>
        reducedMotion
          ? target
          : withTiming(target, { duration: motion.fast, easing: motion.easeOutCurve });
      scale.set(animate(targetScale));
      savedScale.set(targetScale);
      translateX.set(animate(0));
      translateY.set(animate(0));
      savedX.set(0);
      savedY.set(0);
      const zoomedNow = targetScale > GALLERY_ZOOM_THRESHOLD;
      if (zoomedNow !== reportedZoomed.get()) {
        reportedZoomed.set(zoomedNow);
        scheduleOnRN(onZoomedChange, zoomedNow);
      }
    },
  });

  const gesture = useSimultaneousGestures(pinch, zoomPan, dismissPan, doubleTap);

  const imageAnimatedStyle = useAnimatedStyle(() => {
    const dragY = dismissY.get();
    const dismissScale = interpolate(dragY, [0, 260], [1, 0.88], Extrapolation.CLAMP);
    return {
      transform: [
        { translateX: translateX.get() },
        { translateY: translateY.get() + dragY },
        { scale: scale.get() * dismissScale },
      ],
    };
  });

  return (
    <View style={[styles.slide, { width, height }]}>
      <GestureDetector gesture={gesture}>
        <Animated.View style={[styles.slideFrame, imageAnimatedStyle]}>
          {loadFailed ? (
            <View accessibilityRole="alert" style={styles.slideUnavailable}>
              <Text variant="footnote" style={styles.slideUnavailableText}>
                {item.unavailableLabel ?? "Image preview unavailable."}
              </Text>
            </View>
          ) : (
            <Image
              source={source}
              contentFit="contain"
              cachePolicy={imageCachePolicyForUri(item.uri)}
              accessibilityLabel={item.title}
              onError={() => setLoadFailed(true)}
              style={styles.slideImage}
            />
          )}
        </Animated.View>
      </GestureDetector>
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    backgroundColor: theme.desktop.background,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    paddingHorizontal: theme.space.md,
    paddingBottom: theme.space.sm,
    borderBottomWidth: 1,
    borderBottomColor: theme.desktop.border,
    backgroundColor: theme.desktop.card,
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.radius.md,
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
  },
  title: {
    ...sansWeight("semibold"),
    fontSize: 15,
    lineHeight: 20,
    color: theme.desktop.foreground,
    flexShrink: 1,
  },
  subtitle: {
    ...sansWeight("regular"),
    fontSize: 12,
    lineHeight: 16,
    color: theme.desktop.mutedForeground,
  },
  counterBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: theme.radius.pill,
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.muted,
    flexShrink: 0,
  },
  counterText: {
    ...sansWeight("medium"),
    fontSize: 11.5,
    lineHeight: 15,
    fontVariant: ["tabular-nums"],
    color: theme.desktop.mutedForeground,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  pager: {
    flex: 1,
  },
  slide: {
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  slideFrame: {
    width: "100%",
    height: "100%",
    padding: theme.space.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  slideImage: {
    width: "100%",
    height: "100%",
  },
  slideUnavailable: {
    paddingHorizontal: theme.space.lg,
    paddingVertical: theme.space.md,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.muted,
  },
  slideUnavailableText: {
    textAlign: "center",
    color: theme.desktop.mutedForeground,
  },
  filmstripContainer: {
    paddingTop: theme.space.sm,
    borderTopWidth: 1,
    borderTopColor: theme.desktop.border,
    backgroundColor: theme.desktop.card,
  },
  filmstripTrack: {
    paddingHorizontal: theme.space.md,
    gap: theme.space.sm,
    alignItems: "center",
  },
  thumbFrame: {
    width: FILMSTRIP_THUMB_WIDTH,
    height: 44,
    borderRadius: theme.radius.sm,
    borderCurve: "continuous",
    overflow: "hidden",
    backgroundColor: theme.desktop.muted,
    variants: {
      selected: {
        true: {
          borderWidth: 2,
          borderColor: theme.colors.tint,
          opacity: 1,
        },
        false: {
          borderWidth: 1,
          borderColor: theme.desktop.border,
          opacity: 0.6,
        },
      },
    },
  },
  thumbImage: {
    width: "100%",
    height: "100%",
  },
}));
