import {
  type ComponentRef,
  type PropsWithChildren,
  type ReactElement,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import {
  type AccessibilityRole,
  Dimensions,
  Modal,
  Platform,
  Pressable,
  type ScaledSize,
  useWindowDimensions,
  View,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, {
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { type EdgeInsets, useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { scheduleOnRN } from "react-native-worklets";
import { useMenuCoversToasts } from "@/feedback/feedback-host";
import { useAppTheme } from "@/theme/app-theme-context";
import { motion } from "@/theme/tokens";
import { AndroidPopoverSlot } from "./android-popover-layer";
import { useAndroidPopoverWindow } from "./android-popover-window";
import { ModalSystemBars } from "./app-system-bars";
import { blurFocusedField } from "./keyboard-dismiss";
import { type PopoverAnchor, type PopoverPlacement, placePopover } from "./popover-placement";
import { type PopoverState, usePopoverState } from "./use-popover-state";

type PopoverViewport = { screen: ScaledSize; insets: EdgeInsets };

/** The place and width of an open card, and the viewport used to size its contents. */
type OpenPlacement = PopoverPlacement & { width: number; viewport: PopoverViewport };

/** The size of a card for the window and its safe area at the time it opens. */
export type PopoverCardSize = (
  screen: ScaledSize,
  insets: EdgeInsets,
) => { width: number; height: number };

export type PopoverView = PopoverState<OpenPlacement>["view"];

export type PopoverTrigger = RefObject<ComponentRef<typeof View> | null>;

export type AnchoredPopoverState = Pick<
  PopoverState<OpenPlacement>,
  "active" | "cancel" | "view"
> & {
  trigger: PopoverTrigger;
  show: (anchor?: PopoverTrigger) => void;
};

/** Measure only on open so closed menus in a list do no layout work. */
export const useAnchoredPopover = (
  cardSize: PopoverCardSize,
  onOpenChange?: (open: boolean) => void,
  ownerKey?: string,
): AnchoredPopoverState => {
  const insets = useSafeAreaInsets();
  const trigger = useRef<ComponentRef<typeof View>>(null);
  const androidWindow = useAndroidPopoverWindow();
  const { begin, active, cancel, view } = usePopoverState<OpenPlacement>({
    nativeModal: Platform.OS !== "android",
    ownerKey,
    onOpenChange,
  });
  const latestSize = useRef(cardSize);
  useLayoutEffect(() => {
    latestSize.current = cardSize;
  }, [cardSize]);
  const measureAndOpen = useCallback(
    (request: ReturnType<typeof begin>, source: PopoverTrigger) => {
      if (!request.isCurrent()) return;
      const triggerView = source.current;
      if (!triggerView) return;
      const sizeOf = latestSize.current;
      // Read at the press, so a closed popover of a list row needs no window subscription.
      // react-doctor-disable-next-line react-doctor/rn-no-dimensions-get
      const screen = Dimensions.get("window");
      const open = (anchor: PopoverAnchor, bounds: ScaledSize): void => {
        const size = sizeOf(bounds, insets);
        request.open({
          ...placePopover(anchor, size, bounds, insets),
          width: size.width,
          viewport: { screen: bounds, insets },
        });
      };
      if (Platform.OS !== "android") {
        triggerView.measureInWindow((x, y, width, height) => open({ x, y, width, height }, screen));
        return;
      }
      if (!androidWindow) throw new Error("Android popovers require an AndroidPopoverLayer.");
      androidWindow.boundsRef.current?.measureInWindow((left, top, windowWidth, windowHeight) => {
        if (!request.isCurrent()) return;
        triggerView.measureInWindow((x, y, width, height) => {
          open(
            { x: x - left, y: y - top, width, height },
            { ...screen, width: windowWidth, height: windowHeight },
          );
        });
      });
    },
    [androidWindow, insets],
  );
  const show = useCallback(
    (source: PopoverTrigger = trigger) => {
      const request = begin();
      if (KeyboardController.isVisible()) {
        // Let the trigger reach its resting position before measuring it.
        void KeyboardController.dismiss().then(() => {
          if (!request.isCurrent()) return;
          requestAnimationFrame(() => measureAndOpen(request, source));
        });
        return;
      }
      blurFocusedField();
      measureAndOpen(request, source);
    },
    [begin, measureAndOpen],
  );
  return { trigger, show, active, cancel, view };
};

type CardProps = PropsWithChildren<{
  accessibilityRole?: AccessibilityRole | undefined;
  accessibilityLabel?: string | undefined;
}>;

/**
 * A card anchored to its trigger, as the desktop dropdowns and popovers: a surface with an
 * outline and a shadow over a light scrim. A tap outside the card closes it.
 */
export function AnchoredPopover({
  popover,
  children,
  ...card
}: Omit<CardProps, "children"> & {
  popover: PopoverView;
  children: (viewport: PopoverViewport) => ReactElement;
}): ReactElement | null {
  const { placement, close } = popover;
  const content = placement ? (
    <PopoverCard {...card} popover={popover} placement={placement}>
      {children(placement.viewport)}
    </PopoverCard>
  ) : null;
  if (Platform.OS === "android") {
    return content ? <AndroidPopoverSlot close={close} card={content} /> : null;
  }
  if (!popover.mounted) return null;
  return (
    <Modal
      visible={placement !== null}
      supportedOrientations={["portrait", "portrait-upside-down", "landscape"]}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => close()}
      onDismiss={popover.dismissed}
    >
      {content}
    </Modal>
  );
}

function PopoverCard({
  popover,
  placement,
  accessibilityRole,
  accessibilityLabel,
  children,
}: CardProps & { popover: PopoverView; placement: OpenPlacement }): ReactElement {
  const theme = useAppTheme();
  useMenuCoversToasts();
  const { closing, close, hide } = popover;
  const progress = useSharedValue(Platform.OS === "android" ? 1 : 0);
  useEffect(() => {
    if (closing) {
      progress.set(
        withTiming(
          0,
          { duration: Platform.OS === "android" ? 65 : 110, easing: motion.easeOutCurve },
          (finished) => {
            if (finished) scheduleOnRN(hide);
          },
        ),
      );
      return;
    }
    if (Platform.OS === "android") {
      progress.set(1);
    } else {
      progress.set(0);
      progress.set(withTiming(1, { duration: 160, easing: motion.easeOutCurve }));
    }
  }, [closing, hide, placement, progress]);
  const dimensions = useWindowDimensions();
  const openedDimensionsRef = useRef(dimensions);
  useEffect(() => {
    const opened = openedDimensionsRef.current;
    if (
      opened.width !== dimensions.width ||
      opened.height !== dimensions.height ||
      opened.fontScale !== dimensions.fontScale
    ) {
      close();
    }
  }, [close, dimensions.fontScale, dimensions.height, dimensions.width]);
  const reducedMotion = useReducedMotion();
  const scales = Platform.OS !== "android" && !reducedMotion;
  const cardStyle = useAnimatedStyle(() => {
    const value = progress.get();
    return scales
      ? { opacity: value, transform: [{ scale: interpolate(value, [0, 1], [0.94, 1]) }] }
      : { opacity: value };
  });
  const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.get() }));
  const nativeModal = Platform.OS !== "android";
  const Root = nativeModal ? GestureHandlerRootView : View;
  return (
    <Root style={styles.root}>
      {nativeModal ? <ModalSystemBars icons={theme.scheme === "dark" ? "light" : "dark"} /> : null}
      <Pressable
        style={styles.backdrop}
        onPress={() => close()}
        accessibilityRole="button"
        accessibilityLabel="Close"
      >
        <Animated.View style={[styles.scrim, scrimStyle]} />
      </Pressable>
      <View
        pointerEvents="box-none"
        style={[
          styles.slot,
          { width: placement.width, top: placement.top, left: placement.left },
          placement.height === null
            ? null
            : { height: placement.height, justifyContent: "flex-end" },
        ]}
      >
        <Animated.View
          accessibilityViewIsModal
          accessibilityRole={accessibilityRole}
          accessibilityLabel={accessibilityLabel}
          style={[
            styles.card,
            { maxHeight: placement.maxHeight, transformOrigin: placement.origin },
            cardStyle,
          ]}
        >
          {children}
        </Animated.View>
      </View>
    </Root>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1 },
  backdrop: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  scrim: { flex: 1, backgroundColor: theme.colors.scrimSoft },
  slot: { position: "absolute" },
  card: {
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
    boxShadow: theme.shadows.overlay,
  },
}));
