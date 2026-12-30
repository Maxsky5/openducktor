import { useRecyclingState } from "@shopify/flash-list";
import {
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
  Extrapolation,
  interpolate,
  type SharedValue,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { scheduleOnRN } from "react-native-worklets";
import { haptics } from "@/ui/haptics";
import { Icon, type IconName } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { ACTION_WIDTH, swipeTarget } from "./swipe-row-motion";

/** Closes an open row. */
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

type RowAction = { id: string; label: string; icon: IconName };

const HIDDEN_ACTION = { opacity: 0 };

function SwipeAction({
  action,
  side,
  offset,
  open,
  onPress,
}: {
  action: RowAction;
  side: "left" | "right";
  offset: SharedValue<number>;
  open: boolean;
  onPress: (id: string) => void;
}): ReactElement {
  const reducedMotion = useReducedMotion();
  // The action grows into place as the row opens. Reduced motion keeps the fade only.
  const actionStyle = useAnimatedStyle(() => {
    const shown = offset.get() / (side === "left" ? ACTION_WIDTH : -ACTION_WIDTH);
    if (shown <= 0) return HIDDEN_ACTION;
    return {
      opacity: interpolate(shown, [0, 0.6], [0, 1], Extrapolation.CLAMP),
      transform: [
        { scale: reducedMotion ? 1 : interpolate(shown, [0, 1], [0.85, 1], Extrapolation.CLAMP) },
      ],
    };
  });
  return (
    <View
      style={[styles.action, styles[side]]}
      pointerEvents={open ? "auto" : "none"}
      accessibilityElementsHidden={!open}
      importantForAccessibility={open ? "auto" : "no-hide-descendants"}
    >
      <Animated.View style={[styles.actionFrame, actionStyle]}>
        <Touchable
          feedback="scale"
          onPress={() => onPress(action.id)}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          containerStyle={styles.actionTouch}
          style={styles.actionButton}
        >
          <Icon name={action.icon} size={18} color="onTint" />
          <Text variant="caption2" tone="onTint" numberOfLines={1}>
            {action.label}
          </Text>
        </Touchable>
      </Animated.View>
    </View>
  );
}

const SETTLE = { duration: 300, dampingRatio: 0.85 } as const;

/**
 * A horizontal swipe reveals one action. A tap on the action runs it. A tap on the row closes it.
 * The row menu also has each action.
 *
 * The swipe starts only on a sideways drag: a drag that moves up or down first fails it, so the
 * list scrolls even when the finger drifts sideways.
 *
 * A list cell can show another entry after a search, a fold, or a live update. A new `resetKey`
 * then closes the row, so the next entry does not show the action of the last one.
 */
export function SwipeRow({
  resetKey,
  swipeLeft,
  swipeRight,
  onAction,
  group,
  children,
}: {
  /** The identity of the entry that the row shows. */
  resetKey: string;
  swipeLeft: RowAction | null;
  swipeRight: RowAction | null;
  onAction: (id: string) => void;
  group: SwipeRowGroup;
  children: ReactNode;
}): ReactElement {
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
      if (next !== 0) {
        // The swipe commits here: the row snaps open in this frame.
        if (next !== target) haptics.light();
        group.willOpen(handle);
      } else {
        group.closed(handle);
      }
    },
    [group, handle, setTarget, target],
  );
  const pressAction = (id: string) => {
    handle.close();
    onAction(id);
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
      if (!available) offset.set(next * 0.15);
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
        <SwipeAction
          action={swipeRight}
          side="left"
          offset={offset}
          open={target > 0}
          onPress={pressAction}
        />
      ) : null}
      {swipeLeft ? (
        <SwipeAction
          action={swipeLeft}
          side="right"
          offset={offset}
          open={target < 0}
          onPress={pressAction}
        />
      ) : null}
      <GestureDetector gesture={pan}>
        <Animated.View style={frontStyle}>
          {/* While the row is open, a tap on it closes it instead of opening the row. */}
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
  action: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: ACTION_WIDTH,
    paddingVertical: theme.space.sm,
  },
  left: { left: 0, paddingLeft: theme.space.sm, paddingRight: theme.space.xs },
  right: { right: 0, paddingRight: theme.space.sm, paddingLeft: theme.space.xs },
  actionFrame: { flex: 1 },
  actionTouch: { flex: 1 },
  actionButton: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    backgroundColor: theme.colors.tintFill,
    boxShadow: theme.shadows.primary,
  },
}));
