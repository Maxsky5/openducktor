import { useRecyclingState } from "@shopify/flash-list";
import {
  type ComponentRef,
  type ReactElement,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { Pressable, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  clamp,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { scheduleOnRN } from "react-native-worklets";
import type { PopoverTrigger } from "@/ui/anchored-popover";
import { haptics } from "@/ui/haptics";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import type { SessionSwipeAction, SessionSwipeActions } from "./session-list-model";
import { ACTION_WIDTH, swipeTarget } from "./swipe-row-motion";

type SwipeRowHandle = { close: () => void };

/** Keeps one swiped row open at a time, and closes it when the list scrolls. */
export type SwipeRowGroup = {
  willOpen: (row: SwipeRowHandle) => void;
  closed: (row: SwipeRowHandle) => void;
  closeOpenRow: () => void;
};

export const useSwipeRowGroup = (): SwipeRowGroup => {
  const open = useRef<SwipeRowHandle | null>(null);
  return useMemo(
    () => ({
      willOpen: (row) => {
        if (open.current !== null && open.current !== row) open.current.close();
        open.current = row;
      },
      closed: (row) => {
        if (open.current === row) open.current = null;
      },
      closeOpenRow: () => {
        open.current?.close();
        open.current = null;
      },
    }),
    [],
  );
};

type SwipeButtonProps = {
  action: SessionSwipeAction;
  side: "left" | "right";
  offset: SharedValue<number>;
  open: boolean;
  onPress: (id: SessionSwipeAction["id"], anchor: PopoverTrigger) => void;
};

function SwipeButton({ action, side, offset, open, onPress }: SwipeButtonProps): ReactElement {
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const foreground = action.id === "archive" ? styles.archiveForeground : styles.actionForeground;
  const reveal = useAnimatedStyle(() => {
    const distance = side === "left" ? offset.get() : -offset.get();
    return { opacity: clamp(distance / (ACTION_WIDTH / 2), 0, 1) };
  });
  return (
    <Animated.View
      style={[styles.action, styles[side], styles[action.id], reveal]}
      pointerEvents={open ? "auto" : "none"}
      accessibilityElementsHidden={!open}
      importantForAccessibility={open ? "auto" : "no-hide-descendants"}
    >
      <View ref={anchor} collapsable={false} style={styles.actionFrame}>
        <Touchable
          feedback="opacity"
          onPress={() => onPress(action.id, anchor)}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          containerStyle={styles.actionTouch}
          style={styles.actionButton}
        >
          <Icon name={action.icon} size={22} colorStyle={foreground} />
          <Text
            variant="caption1"
            weight="semibold"
            style={foreground}
            numberOfLines={1}
            maxFontSizeMultiplier={1.5}
          >
            {action.label}
          </Text>
        </Touchable>
      </View>
    </Animated.View>
  );
}

const SETTLE = { duration: 300, dampingRatio: 0.85, overshootClamping: true } as const;

type SwipeRowProps = SessionSwipeActions & {
  /** FlashList changes this key when the cell starts showing a different session. */
  resetKey: string;
  onAction: SwipeButtonProps["onPress"];
  group: SwipeRowGroup;
  children: ReactNode;
};

/** A horizontal swipe reveals an action. Tap the button to run it or the row to close it. */
export function SwipeRow({
  resetKey,
  swipeLeft,
  swipeRight,
  onAction,
  group,
  children,
}: SwipeRowProps): ReactElement {
  const offset = useSharedValue(0);
  const dragStart = useSharedValue(0);
  const canSwipeLeft = swipeLeft !== null;
  const canSwipeRight = swipeRight !== null;
  const [target, setTarget] = useRecyclingState(0, [resetKey, canSwipeLeft, canSwipeRight]);
  const open = target !== 0;
  const action = target > 0 ? swipeRight : swipeLeft;
  // A swipe back closes the row even if the finger passes the resting position.
  const allowLeft = canSwipeLeft && target <= 0;
  const allowRight = canSwipeRight && target >= 0;
  const handle = useMemo<SwipeRowHandle>(
    () => ({
      close: () => {
        offset.set(withSpring(0, SETTLE));
        setTarget(0);
      },
    }),
    [offset, setTarget],
  );
  // The shared value cannot change while React renders, so the offset resets in this cleanup.
  useLayoutEffect(
    () => () => {
      offset.set(0);
      group.closed(handle);
    },
    [group, handle, offset, resetKey, canSwipeLeft, canSwipeRight],
  );
  const settle = useCallback(
    (next: number) => {
      setTarget(next);
      if (next === 0) {
        group.closed(handle);
        return;
      }
      if (next !== target) haptics.light();
      group.willOpen(handle);
    },
    [group, handle, setTarget, target],
  );
  const pressAction: SwipeButtonProps["onPress"] = (id, anchor) => {
    handle.close();
    onAction(id, anchor);
  };
  const pan = usePanGesture({
    enabled: canSwipeLeft || canSwipeRight,
    activeOffsetX: [-12, 12],
    failOffsetY: [-8, 8],
    onActivate: () => {
      dragStart.set(offset.get());
    },
    onUpdate: (event) => {
      const next = dragStart.get() + event.translationX;
      const available = next < 0 ? allowLeft : allowRight;
      const distance = Math.abs(next);
      if (!available) offset.set(0);
      else if (distance > ACTION_WIDTH) {
        offset.set(Math.sign(next) * (ACTION_WIDTH + (distance - ACTION_WIDTH) / 8));
      } else offset.set(next);
    },
    onDeactivate: (event) => {
      const next = swipeTarget(
        dragStart.get() + event.translationX,
        event.velocityX,
        allowLeft,
        allowRight,
      );
      offset.set(withSpring(next, { ...SETTLE, velocity: event.velocityX }));
      scheduleOnRN(settle, next);
    },
  });
  const frontStyle = useAnimatedStyle(() => ({ transform: [{ translateX: offset.get() }] }));
  return (
    <View>
      {swipeRight ? (
        <SwipeButton
          action={swipeRight}
          side="left"
          offset={offset}
          open={target > 0}
          onPress={pressAction}
        />
      ) : null}
      {swipeLeft ? (
        <SwipeButton
          action={swipeLeft}
          side="right"
          offset={offset}
          open={target < 0}
          onPress={pressAction}
        />
      ) : null}
      <GestureDetector gesture={pan}>
        <Animated.View style={[styles.front, frontStyle]}>
          <View
            pointerEvents={open ? "none" : "auto"}
            accessibilityElementsHidden={open}
            importantForAccessibility={open ? "no-hide-descendants" : "auto"}
          >
            {children}
          </View>
          {open && action ? (
            <Pressable
              style={styles.closeOverlay}
              onPress={handle.close}
              accessibilityRole="button"
              accessibilityLabel={`Close ${action.label}`}
            />
          ) : null}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  closeOverlay: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  // Some session surfaces are translucent. Keep the action behind the rounded card.
  front: {
    backgroundColor: theme.desktop.sidebar,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
  },
  action: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: "50%",
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
  },
  left: { left: 0, alignItems: "flex-start" },
  right: { right: 0, alignItems: "flex-end" },
  snooze: { backgroundColor: theme.palette.indigo600 },
  archive: { backgroundColor: theme.palette.orange400 },
  archiveForeground: { color: theme.palette.orange950 },
  actionForeground: { color: theme.colors.onTint },
  discard_draft: { backgroundColor: theme.desktop.destructiveFill },
  actionFrame: { flex: 1, width: ACTION_WIDTH },
  actionTouch: { flex: 1 },
  actionButton: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.space.xs,
  },
}));
