import {
  cloneElement,
  createContext,
  type PropsWithChildren,
  type ReactElement,
  use,
  useCallback,
  useEffect,
  useRef,
} from "react";
import {
  BackHandler,
  findNodeHandle,
  Platform,
  type StyleProp,
  useWindowDimensions,
  type ViewStyle,
} from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  type AnimatedScreenTransition,
  Easing,
  type ScreenTransitionConfig,
  startScreenTransition,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { GestureProviderProps, ScreenStackProps } from "react-native-screens";
// `GestureDetectorProvider` gives the stack its detector through this context. The app gives its
// own detector, so the context comes from the source module that `ScreenStack` reads.
import { GHContext } from "react-native-screens/src/contexts";
import {
  AttachedBackContext,
  type InlineSwipe,
  InlineSwipeContext,
  useInlineSwipeBack,
} from "./swipe-back";
import {
  clearSwipeRevealedRouteKey,
  setSwipeRevealedRouteKey,
  swipeDismissDurationMs,
  swipeDismissTriggerX,
} from "./swipe-back-state";

/**
 * A swipe back starts anywhere on the screen once the finger moves this far to the end side. A
 * horizontal native gesture takes the touch first, including fast swipes in code blocks and tables.
 */
const START_DISTANCE = 16;
/** A release past this part of the width, or a flick, goes back. */
const BACK_FRACTION = 1 / 3;
/** A release faster than this, in points per second, goes back at any distance. */
const FLICK_VELOCITY = 500;
const CANCEL_SETTLE = { duration: 180, dampingRatio: 1, overshootClamping: true } as const;
const DISMISS_EASING = Easing.out(Easing.cubic);

function shouldGoBack(
  end: { canceled: boolean; velocityX: number; translationX: number },
  width: number,
) {
  "worklet";
  return (
    !end.canceled &&
    (end.velocityX > FLICK_VELOCITY ||
      (end.velocityX > -FLICK_VELOCITY && end.translationX > width * BACK_FRACTION))
  );
}

type PaneProps = PropsWithChildren<{
  close: (() => void) | null;
  style: StyleProp<ViewStyle>;
}>;

export function InlineSwipePane({ close, style, children }: PaneProps) {
  const { offset, style: swipe } = useInlineSwipeBack(close);
  const pane = <Animated.View style={[style, close && swipe]}>{children}</Animated.View>;
  return Platform.OS === "ios" ? (
    <IosEdgeSwipe close={close} offset={offset}>
      {pane}
    </IosEdgeSwipe>
  ) : (
    pane
  );
}

/** A child shares the route. An iOS stack swipe would reveal the session list and reset the parent. */
function IosEdgeSwipe({
  close,
  offset,
  children,
}: {
  close: PaneProps["close"];
  offset: InlineSwipe["offset"];
  children: ReactElement;
}) {
  const { width } = useWindowDimensions();
  const pan = usePanGesture({
    enabled: close !== null,
    hitSlop: { left: 0, width: 20 },
    activeOffsetX: START_DISTANCE,
    failOffsetX: -START_DISTANCE,
    failOffsetY: [-START_DISTANCE, START_DISTANCE],
    onUpdate: (event) => {
      offset.set(Math.max(0, event.translationX));
    },
    onDeactivate: (end) => {
      const back = shouldGoBack(end, width);
      const x = Math.max(0, end.translationX);
      const finish = (finished: boolean | undefined) => {
        "worklet";
        if (finished && back && close) scheduleOnRN(close);
      };
      if (back) {
        const duration = swipeDismissDurationMs(x, width, end.velocityX);
        if (duration === 0) {
          offset.set(width);
          finish(true);
        } else {
          offset.set(withTiming(width, { duration, easing: DISMISS_EASING }, finish));
        }
      } else {
        offset.set(withSpring(0, { ...CANCEL_SETTLE, velocity: end.velocityX }, finish));
      }
    },
  });
  return <GestureDetector gesture={pan}>{children}</GestureDetector>;
}

type ShadowNode = ScreenTransitionConfig["topScreenId"];
type ScreenRef = NonNullable<GestureProviderProps["screensRefs"]>["current"][string]["current"];
/** The Fabric fields of a host instance that react-native-screens reads for this transition. */
type HostInstance = NonNullable<ScreenRef> & {
  __nativeTag: number;
  __internalInstanceHandle: { stateNode: { node: ShadowNode } };
};
const screenHost = (screen: ScreenRef | undefined): HostInstance | null | undefined => {
  // SAFETY: ScreenStack stores a Fabric host instance or null in each route ref.
  return screen as HostInstance | null | undefined;
};
type TurboModule = {
  startTransition: (stackTag: number) => {
    topScreenTag: number;
    belowTopScreenTag: number;
    canStartTransition: boolean;
  };
  updateTransition: (stackTag: number, progress: number) => void;
  finishTransition: (stackTag: number, canceled: boolean) => void;
};

// SAFETY: react-native-screens installs this JSI module when it loads. It is absent only when
// the native library is missing, and the swipe then stays off.
const screensModule = (globalThis as { RNScreensTurboModule?: TurboModule }).RNScreensTurboModule;
const SwipeBackContext = createContext<(() => boolean) | null>(null);

type AttachedScreens = { top: number; below: number; topKey: string; belowKey: string };
type SwipeTarget =
  | { kind: "inline"; pane: InlineSwipe }
  | { kind: "screen"; tag: number; attachedKey: string | null; revealedKey: string | null };

export const useSwipeBackRequest = () => use(SwipeBackContext);

/**
 * The top screen follows the finger and the screen below stays still. The native bar of a root
 * screen draws outside its screen view, so a moving screen below would leave its bar behind.
 */
const SWIPE_BACK: AnimatedScreenTransition = {
  topScreenStyle: (event) => {
    "worklet";
    return { transform: [{ translateX: event.translationX }] };
  },
  belowTopScreenStyle: () => {
    "worklet";
    return {};
  },
};

const at = (translationX: number) => {
  "worklet";
  return {
    x: 0,
    y: 0,
    absoluteX: 0,
    absoluteY: 0,
    translationX,
    translationY: 0,
    velocityX: 0,
    velocityY: 0,
  };
};

type StackCallback =
  GestureProviderProps["gestureDetectorBridge"]["current"]["stackUseEffectCallback"];

/** Gives the stack the callback that it calls with its ref after each render. */
const connectStack = (
  bridge: GestureProviderProps["gestureDetectorBridge"],
  callback: StackCallback,
): void => {
  bridge.current.stackUseEffectCallback = callback;
};

/**
 * The Android swipe back of a native stack. The finger moves the top screen on the UI thread and
 * shows the screen below. A release past a third of the width, or a flick, goes back.
 *
 * `ScreenStack` warns about a detector with another name, so the component keeps the name of the
 * react-native-screens detector.
 */
function GHWrapper({
  children,
  gestureDetectorBridge,
  goBackGesture,
  currentScreenId,
  screensRefs,
}: PropsWithChildren<GestureProviderProps>): ReactElement {
  const { width, height } = useWindowDimensions();
  const stackTag = useSharedValue(-1);
  const screens = useSharedValue<Record<number, ShadowNode>>({});
  const screenTags = useRef("");
  const inlineSwipe = useSharedValue<InlineSwipe | null>(null);
  const attachedBack = use(AttachedBackContext);
  const attachedScreens = useSharedValue<AttachedScreens | null>(null);
  const event = useSharedValue(at(0));
  const drive = useSharedValue(0);
  // The gesture settles after the finger lifts. A successful dismissal then waits for Android.
  const active = useSharedValue(false);
  const tracking = useSharedValue<SwipeTarget | null>(null);
  const dismissingTag = useSharedValue<number | null>(null);
  const backRequested = useSharedValue(false);
  const attachedDismissed = useSharedValue(false);
  const revealedByStackRef = useRef<string | null>(null);

  const revealRoute = useCallback((key: string) => {
    revealedByStackRef.current = key;
    setSwipeRevealedRouteKey(key);
  }, []);

  const clearRevealedRoute = useCallback((key: string | null) => {
    const target = key ?? revealedByStackRef.current;
    if (target === null) return;
    if (revealedByStackRef.current === target) revealedByStackRef.current = null;
    clearSwipeRevealedRouteKey(target);
  }, []);

  // Clear any swipe-revealed screen state owned by this stack if it unmounts mid-gesture.
  useEffect(() => () => clearRevealedRoute(null), [clearRevealedRoute]);

  // Back can commit a swipe while it settles. A dismissal in progress already handles Back.
  const requestBack = useCallback(() => {
    if (dismissingTag.get() !== null) return true;
    if (!active.get()) return false;
    backRequested.set(true);
    return true;
  }, [active, backRequested, dismissingTag]);

  useEffect(() => {
    if (goBackGesture === undefined) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", requestBack);
    return () => subscription.remove();
  }, [goBackGesture, requestBack]);

  // Children run their effects first, so the stack calls this callback after it is set.
  useEffect(() => {
    connectStack(gestureDetectorBridge, (stackRef) => {
      stackTag.set(findNodeHandle(stackRef.current) ?? -1);
    });
  });
  // The stack renders again for each pushed or popped screen, so the map stays current.
  useEffect(() => {
    const next: Record<number, ShadowNode> = {};
    for (const ref of Object.values(screensRefs?.current ?? {})) {
      const host = screenHost(ref.current);
      if (host) next[host.__nativeTag] = host.__internalInstanceHandle.stateNode.node;
    }
    // A new Fabric node can retain a whole transcript on the UI thread. The transition only
    // needs one node per native screen, even when its header or content changes.
    const tags = Object.keys(next).join(",");
    if (screenTags.current !== tags) {
      screens.set(next);
      screenTags.current = tags;
    }
    if (attachedBack && currentScreenId === attachedBack.topKey) {
      const top = screenHost(screensRefs?.current[attachedBack.topKey]?.current);
      const below = screenHost(screensRefs?.current[attachedBack.belowKey]?.current);
      attachedScreens.set(
        top && below
          ? {
              top: top.__nativeTag,
              below: below.__nativeTag,
              topKey: attachedBack.topKey,
              belowKey: attachedBack.belowKey,
            }
          : null,
      );
    } else {
      attachedScreens.set(null);
    }
  });

  // SAFETY: ScreenStack gives the detector its native stack element as its only child.
  const stack = children as ReactElement<Pick<ScreenStackProps, "onFinishTransitioning">>;
  const onFinishTransitioning: NonNullable<ScreenStackProps["onFinishTransitioning"]> = (end) => {
    stack.props.onFinishTransitioning?.(end);
    const tag = dismissingTag.get();
    if (tag === null) return;
    const stillInStack = Object.values(screensRefs?.current ?? {}).some(
      (ref) => screenHost(ref.current)?.__nativeTag === tag,
    );
    if (!stillInStack) dismissingTag.set(null);
  };

  const dismissAttached = useCallback(
    (key: string, revealedKey: string | null) => {
      if (!attachedBack?.dismiss(key)) dismissingTag.set(null);
      clearRevealedRoute(revealedKey);
    },
    [attachedBack, clearRevealedRoute, dismissingTag],
  );

  const pan = usePanGesture({
    enabled: goBackGesture !== undefined && screensModule !== undefined,
    activeOffsetX: START_DISTANCE,
    failOffsetX: -START_DISTANCE,
    failOffsetY: [-START_DISTANCE, START_DISTANCE],
    onActivate: () => {
      // finishTransition sends the dismissal to React. Android can still have both fragments
      // attached until it applies that dismissal, and startTransition would attach one again.
      if (!screensModule || active.get() || dismissingTag.get() !== null) return;
      const inline = inlineSwipe.get();
      if (inline) {
        active.set(true);
        tracking.set({ kind: "inline", pane: inline });
        return;
      }
      const tag = stackTag.get();
      const attached = currentScreenId === undefined ? null : attachedScreens.get();
      if (currentScreenId !== undefined && attached?.topKey !== currentScreenId) return;
      const transition = attached
        ? {
            topScreenTag: attached.top,
            belowTopScreenTag: attached.below,
            canStartTransition: true,
          }
        : screensModule.startTransition(tag);
      if (!transition.canStartTransition) return;
      const top = screens.get()[transition.topScreenTag];
      const below = screens.get()[transition.belowTopScreenTag];
      if (top === undefined || below === undefined) {
        if (!attached) screensModule.finishTransition(tag, true);
        return;
      }
      event.set(at(0));
      startScreenTransition({
        stackTag: tag,
        topScreenId: top,
        belowTopScreenId: below,
        screenTransition: SWIPE_BACK,
        sharedEvent: event,
        startingGesturePosition: event,
        isTransitionCanceled: false,
        goBackGesture: "swipeRight",
        screenDimensions: { x: 0, y: 0, width, height, pageX: 0, pageY: 0 },
      });
      if (attached) scheduleOnRN(revealRoute, attached.belowKey);
      attachedDismissed.set(false);
      active.set(true);
      tracking.set({
        kind: "screen",
        tag: transition.topScreenTag,
        attachedKey: attached?.topKey ?? null,
        revealedKey: attached?.belowKey ?? null,
      });
    },
    onUpdate: (update) => {
      const target = tracking.get();
      if (target === null || !screensModule) return;
      const x = Math.max(0, update.translationX);
      if (target.kind === "inline") {
        target.pane.offset.set(x);
        return;
      }
      event.set(at(x));
      if (target.attachedKey === null) screensModule.updateTransition(stackTag.get(), x / width);
    },
    onDeactivate: (end) => {
      const target = tracking.get();
      if (target === null || !screensModule) return;
      tracking.set(null);
      const x = Math.max(0, end.translationX);
      const back = backRequested.get() || shouldGoBack(end, width);
      if (target.kind === "inline") {
        const { offset, close } = target.pane;
        const finishInline = (finished: boolean | undefined) => {
          "worklet";
          if (finished && (back || backRequested.get())) scheduleOnRN(close);
          backRequested.set(false);
          active.set(false);
        };
        if (back) {
          const duration = swipeDismissDurationMs(x, width, end.velocityX);
          if (duration === 0) {
            offset.set(width);
            finishInline(true);
          } else {
            offset.set(withTiming(width, { duration, easing: DISMISS_EASING }, finishInline));
          }
        } else {
          offset.set(withSpring(0, { ...CANCEL_SETTLE, velocity: end.velocityX }, finishInline));
        }
        return;
      }
      const module = screensModule;
      const { tag: topTag, attachedKey, revealedKey } = target;
      const tag = stackTag.get();
      const duration = back ? swipeDismissDurationMs(x, width, end.velocityX) : 0;
      const triggerX =
        back && attachedKey !== null ? swipeDismissTriggerX(x, width, duration) : width + 1;
      const triggerAttachedDismiss = () => {
        "worklet";
        if (attachedDismissed.get() || attachedKey === null) return;
        attachedDismissed.set(true);
        dismissingTag.set(topTag);
        scheduleOnRN(dismissAttached, attachedKey, revealedKey);
      };
      if (back && duration === 0) {
        event.set(at(width));
        event.removeListener(tag);
        if (attachedKey === null) {
          dismissingTag.set(topTag);
          module.finishTransition(tag, false);
        } else {
          triggerAttachedDismiss();
        }
        backRequested.set(false);
        active.set(false);
        return;
      }
      drive.set(x);
      if (back && attachedKey !== null && x >= triggerX) {
        triggerAttachedDismiss();
      }
      // The settle callback removes this listener. An unmount cancels the animation in the cleanup
      // of `useSharedValue`, and the callback runs then too. A listener gets each frame before the
      // end callback; a mapper such as `useAnimatedReaction` runs after it.
      // react-doctor-disable-next-line react-doctor/effect-needs-cleanup -- the settle removes it.
      drive.addListener(tag, (value) => {
        event.set(at(value));
        if (attachedKey === null) module.updateTransition(tag, value / width);
        else if (value >= triggerX) triggerAttachedDismiss();
      });
      const onSettled = () => {
        "worklet";
        drive.removeListener(tag);
        event.removeListener(tag);
        const canceled = !back && !backRequested.get();
        if (attachedKey === null) {
          if (!canceled) dismissingTag.set(topTag);
          module.finishTransition(tag, canceled);
        } else if (!canceled) {
          triggerAttachedDismiss();
        } else {
          scheduleOnRN(clearRevealedRoute, revealedKey);
        }
        backRequested.set(false);
        active.set(false);
      };
      drive.set(
        back
          ? withTiming(width, { duration, easing: DISMISS_EASING }, onSettled)
          : withSpring(0, { ...CANCEL_SETTLE, velocity: end.velocityX }, onSettled),
      );
    },
  });

  return (
    <SwipeBackContext.Provider value={requestBack}>
      <InlineSwipeContext value={inlineSwipe}>
        <GestureDetector gesture={pan}>
          {cloneElement(stack, { onFinishTransitioning })}
        </GestureDetector>
      </InlineSwipeContext>
    </SwipeBackContext.Provider>
  );
}

/**
 * Gives each native stack the Android swipe back (see `useSwipeBackNativeProps`). iOS keeps its
 * native back swipe, so its stacks get no detector.
 */
export function SwipeBackProvider({ children }: PropsWithChildren): ReactElement {
  if (Platform.OS !== "android") return <>{children}</>;
  return <GHContext.Provider value={GHWrapper}>{children}</GHContext.Provider>;
}
