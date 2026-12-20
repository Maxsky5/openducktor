import type { BackgroundAttempt } from "@openducktor/frontend-core/operations/background-operation-store";
import {
  showsOperationToast,
  useBackgroundAttempts,
} from "@openducktor/frontend-core/operations/use-background-attempts";
import {
  BackgroundOperationCard,
  BackgroundOperationResults,
} from "./background-operation-feedback";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  showsStartupToast,
  type StartupAttempt,
  useStartupAttempts,
} from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import {
  type PropsWithChildren,
  type ReactElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Platform, ScrollView, useWindowDimensions, View } from "react-native";
import Animated, {
  FadeIn,
  FadeInDown,
  FadeOut,
  LayoutAnimationConfig,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { GestureDetector } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";
import { StyleSheet } from "react-native-unistyles";
import { useStore } from "zustand";
import { useFeedbackStore } from "@/app-shell/app-services";
import { appStateVisibility } from "@/composition/app-visibility";
import { startupCoveredBy, toastWindowOf } from "@/feedback/feedback-store";
import { toastStyles } from "@/feedback/toast-styles";
import { useStackOverflow } from "@/feedback/use-stack-overflow";
import { useSwipeToDismiss } from "@/feedback/use-swipe-to-dismiss";
import {
  useStartupPresentation,
  useStartupPresentationActions,
} from "./startup-presentation-context";
import { StartupTrace } from "./startup-trace";
import { useAppTheme } from "@/theme/app-theme-context";
import { motion } from "@/theme/tokens";

const CARD_ENTERING = FadeInDown.duration(motion.base)
  .easing(motion.easeOutCurve)
  .withInitialValues({ transform: [{ translateY: 8 }] })
  .reduceMotion(ReduceMotion.System);
const CARD_ENTERING_REDUCED = FadeIn.duration(motion.fast)
  .easing(motion.easeOutCurve)
  .reduceMotion(ReduceMotion.Never);
const CARD_EXITING = FadeOut.duration(motion.fast)
  .easing(motion.easeOutCurve)
  .reduceMotion(ReduceMotion.Never);
const CARD_RESIZE = {
  duration: motion.base,
  easing: motion.easeOutCurve,
  reduceMotion: ReduceMotion.System,
};

/** Startup feedback has its own retention and count, while it shares native window placement. */
export function StartupProgressHost(): ReactElement | null {
  const feedback = useFeedbackStore();
  const visible = useStartupAttempts().filter(showsStartupToast);
  const operations = useBackgroundAttempts().filter(showsOperationToast);
  const startupVisible = visible.length > 0 || operations.length > 0;
  useEffect(() => {
    feedback.setStartupVisible(startupVisible);
    return () => feedback.setStartupVisible(false);
  }, [feedback, startupVisible]);
  const inRoot = useStore(feedback.store, (state) => toastWindowOf(state) === null);
  return (
    <>
      {Platform.OS === "ios" ? (
        <FullWindowOverlay unstable_accessibilityContainerViewIsModal={false}>
          <StartupStack visible={visible} operations={operations} />
        </FullWindowOverlay>
      ) : inRoot ? (
        <StartupStack visible={visible} operations={operations} />
      ) : null}
      <BackgroundOperationResults />
    </>
  );
}

function StartupStack({
  visible,
  operations,
}: {
  visible: readonly StartupAttempt[];
  operations: readonly BackgroundAttempt[];
}): ReactElement | null {
  // Keep the viewport open while the last native card finishes its exit. The layout callbacks keep
  // the sizes with no render, and the stack holds them only when it empties.
  const measured = useRef({ viewport: 0, content: 0 });
  const [heldSize, setHeldSize] = useState<{ viewport: number; content: number } | null>(null);
  const { startupAttempts, backgroundOperations } = useClientConnection();
  const hidden = useSyncExternalStore(
    appStateVisibility.subscribe,
    appStateVisibility.isHidden,
    appStateVisibility.isHidden,
  );
  const feedback = useFeedbackStore();
  const covered = useStore(feedback.store, startupCoveredBy);
  const toastStackHeight = useStore(feedback.store, (state) => state.toastStackHeight);
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  useEffect(() => {
    if (!hidden) startupAttempts.expireSuccess();
  }, [hidden, startupAttempts]);
  const empty = visible.length === 0 && operations.length === 0;
  useLayoutEffect(() => {
    setHeldSize(empty ? { ...measured.current } : null);
  }, [empty]);
  const top = insets.top + 70 + toastStackHeight + (toastStackHeight > 0 ? theme.space.sm : 0);
  // The stack sits above the tab bar and clears its create button.
  const bottom = insets.bottom + 96;
  const maxHeight = Math.max(0, height - top - bottom);
  const { overflows, onContentSizeChange } = useStackOverflow(maxHeight);
  if (hidden || covered) return null;
  return (
    <LayoutAnimationConfig skipExiting>
      <View
        collapsable={false}
        pointerEvents={empty ? "none" : "box-none"}
        style={[
          styles.host,
          {
            bottom,
            maxHeight,
          },
        ]}
      >
        <ScrollView
          style={[
            toastStyles.stack,
            styles.stack,
            heldSize && { height: heldSize.viewport },
            overflows ? null : toastStyles.stackFits,
          ]}
          contentContainerStyle={[
            toastStyles.stackContent,
            heldSize && { minHeight: heldSize.content },
          ]}
          onLayout={(event) => {
            if (heldSize === null) measured.current.viewport = event.nativeEvent.layout.height;
          }}
          onContentSizeChange={(width, size) => {
            onContentSizeChange(width, size);
            if (heldSize === null) measured.current.content = size;
          }}
          nestedScrollEnabled
          bounces={false}
          alwaysBounceVertical={false}
          overScrollMode="never"
          keyboardShouldPersistTaps="handled"
        >
          {/* Keep native output pages attached while the user's manual starts update card heights. */}
          {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list */}
          {visible.map((attempt) => (
            <ProgressCard
              key={attempt.id}
              attemptId={attempt.id}
              onDismiss={() => startupAttempts.dismiss(attempt.id)}
              stackScrolls={overflows}
            >
              <StartupTrace
                attemptId={attempt.id}
                presentation="notification"
                detailsMaxHeight={maxHeight * 0.45}
              />
            </ProgressCard>
          ))}
          {operations.map((attempt) => (
            <ProgressCard
              key={attempt.id}
              attemptId={attempt.id}
              onDismiss={() => backgroundOperations.dismissToast(attempt.id)}
              stackScrolls={overflows}
            >
              <BackgroundOperationCard attempt={attempt} />
            </ProgressCard>
          ))}
        </ScrollView>
      </View>
    </LayoutAnimationConfig>
  );
}

/**
 * A startup or operation toast. A swipe to a side or down does what its close button does. While
 * the stack or the open steps scroll, only a swipe to a side moves it.
 */
function ProgressCard({
  attemptId,
  onDismiss,
  stackScrolls,
  children,
}: PropsWithChildren<{
  attemptId: string;
  onDismiss: () => void;
  stackScrolls: boolean;
}>): ReactElement {
  const { notificationPresented } = useStartupPresentationActions();
  const stepsOpen = useStartupPresentation().expanded[attemptId]?.has("progress") === true;
  const { pan, swipeStyle } = useSwipeToDismiss(onDismiss, {
    edge: "bottom",
    sideways: stackScrolls || stepsOpen,
  });
  const reducedMotion = useReducedMotion();
  const [firstPresentation] = useState(() => !notificationPresented.has(attemptId));
  useEffect(() => {
    notificationPresented.add(attemptId);
  }, [attemptId, notificationPresented]);
  // The stack grows from the bottom of the screen. The card animates its own height, so the views
  // above it follow each frame and the card bottom stays in place.
  const height = useSharedValue<number | null>(null);
  // The first layout sets the height at once. The JavaScript thread does not read the shared value.
  const hasHeight = useRef(false);
  const resizeStyle = useAnimatedStyle(() => {
    const value = height.get();
    return value === null ? {} : { height: value };
  });
  const entering = reducedMotion ? CARD_ENTERING_REDUCED : CARD_ENTERING;
  return (
    <Animated.View {...(firstPresentation ? { entering } : {})} exiting={CARD_EXITING}>
      <GestureDetector gesture={pan}>
        <Animated.View style={[toastStyles.card, swipeStyle]}>
          <Animated.View style={[styles.resize, resizeStyle]}>
            <View
              onLayout={(event) => {
                const next = event.nativeEvent.layout.height;
                height.set(hasHeight.current ? withTiming(next, CARD_RESIZE) : next);
                hasHeight.current = true;
              }}
            >
              {children}
            </View>
          </Animated.View>
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  host: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  stack: { flexShrink: 1 },
  resize: { overflow: "hidden" },
});
