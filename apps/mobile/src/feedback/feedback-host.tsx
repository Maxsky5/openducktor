import { type ReactElement, useCallback, useEffect, useId, useLayoutEffect, useState } from "react";
import { AccessibilityInfo, Platform, ScrollView, useWindowDimensions, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, {
  FadeInUp,
  FadeOut,
  LinearTransition,
  ReduceMotion,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";
import { StyleSheet } from "react-native-unistyles";
import { useStore } from "zustand";
import { useFeedbackStore } from "@/app-shell/app-services";
import { motion } from "@/theme/tokens";
import { Button } from "@/ui/button";
import type { IconName } from "@/ui/icon";
import { haptics } from "@/ui/haptics";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useStackOverflow } from "./use-stack-overflow";
import {
  type FeedbackMessage,
  type FeedbackStore,
  toastsCoveredBy,
  toastWindowOf,
} from "./feedback-store";
import { ToastControls, ToastStatusIcon } from "./toast-parts";
import { useSwipeToDismiss } from "./use-swipe-to-dismiss";
import { toastStyles } from "./toast-styles";

const KIND_ICONS = {
  success: "check",
  info: "info",
  warning: "triangle-alert",
  error: "circle-alert",
} as const satisfies Record<FeedbackMessage["kind"], IconName>;

/**
 * The toasts start this far below the top safe area, under the top bar of each screen and sheet,
 * so they never cover Back, Close, Done, or a header menu. The tallest bar is the 64-point header
 * of a full-screen Android sheet. The Android toolbar is 56 points, and the controls of an iOS page
 * sheet and of an Android route sheet end above 64 points.
 */
const TOP_BAR_CLEARANCE = 64 + 6;
const TOAST_ENTERING = FadeInUp.springify().duration(380).dampingRatio(0.82);
const TOAST_EXITING = FadeOut.duration(160);
/** The toasts move and resize together when one opens, folds, or leaves. */
const TOAST_LAYOUT = LinearTransition.duration(motion.base)
  .easing(motion.easeOutCurve)
  .reduceMotion(ReduceMotion.System);

/**
 * The announcement, the haptic, and the timer of one message. The root host runs them, so they run
 * once, also when the toast moves to another window.
 */
function FeedbackEffects({
  entry,
  feedback,
}: {
  entry: FeedbackMessage;
  feedback: FeedbackStore;
}): null {
  const { dismiss } = feedback;
  const expanded = useStore(feedback.store, (state) => state.expanded.includes(entry.id));
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(
      entry.description ? `${entry.message}. ${entry.description}` : entry.message,
    );
    if (entry.kind === "success") haptics.success();
    if (entry.kind === "error") haptics.error();
  }, [entry]);
  // An open toast stays while the reader reads it. Folded again, it waits its full time.
  useEffect(() => {
    if (entry.duration === null || expanded) return;
    const timer = setTimeout(() => dismiss(entry.id), entry.duration);
    return () => clearTimeout(timer);
  }, [dismiss, entry, expanded]);
  return null;
}

const TITLE_LINES = 2;
const DETAIL_LINES = 3;

const pressHint = (long: boolean, expanded: boolean): string => {
  if (!long) return "Dismisses the message.";
  return expanded ? "Shows less of the message." : "Shows the full message.";
};

/**
 * Text that a folded toast cuts at `lines` lines. A hidden copy of the full text counts its lines, as
 * `onTextLayout` of cut text reports only the lines that show on iOS.
 */
function CutText({
  text,
  variant,
  tone,
  lines,
  expanded,
  onCut,
}: {
  text: string;
  variant: "headline" | "footnote";
  tone: "label" | "tertiary";
  lines: number;
  expanded: boolean;
  onCut: (cut: boolean) => void;
}): ReactElement {
  return (
    <View>
      <Text variant={variant} tone={tone} numberOfLines={expanded ? undefined : lines}>
        {text}
      </Text>
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={styles.measure}
      >
        <Text
          variant={variant}
          onTextLayout={(event) => onCut(event.nativeEvent.lines.length > lines)}
        >
          {text}
        </Text>
      </View>
    </View>
  );
}

function FeedbackToast({
  entry,
  feedback,
  exits,
  stackScrolls,
}: {
  entry: FeedbackMessage;
  feedback: FeedbackStore;
  /** False in a modal window, which can slide out with a fading toast still in it. */
  exits: boolean;
  /** The stack scrolls, so a vertical drag scrolls it and does not move the toast. */
  stackScrolls: boolean;
}): ReactElement {
  const { dismiss, markPresented, toggleExpanded } = feedback;
  const close = useCallback(() => dismiss(entry.id), [dismiss, entry.id]);
  const action = entry.action;
  const runAction = useCallback(() => {
    close();
    action?.onClick();
  }, [action, close]);
  const toggle = useCallback(() => toggleExpanded(entry.id), [toggleExpanded, entry.id]);
  const expanded = useStore(feedback.store, (state) => state.expanded.includes(entry.id));
  // Only text that the toast cuts can open. A short message keeps `false`, so its layout causes no
  // render.
  const [titleCut, setTitleCut] = useState(false);
  const [detailCut, setDetailCut] = useState(false);
  const long = titleCut || (Boolean(entry.description) && detailCut);
  // A toast that moves to another window, as when a sheet closes, shows there at once: one toast
  // that enters twice reads as two toasts.
  const [entering] = useState(() =>
    feedback.wasPresented(entry.id) ? {} : { entering: TOAST_ENTERING },
  );
  useEffect(() => markPresented(entry.id), [entry.id, markPresented]);

  const { pan, swipeStyle } = useSwipeToDismiss(close, { edge: "top", sideways: stackScrolls });

  return (
    <Animated.View
      {...entering}
      {...(exits ? { exiting: TOAST_EXITING } : {})}
      layout={TOAST_LAYOUT}
    >
      <GestureDetector gesture={pan}>
        <Animated.View style={swipeStyle}>
          {/* The card animates its own frame in the commit that opens or folds it, and clips the
          new content while it grows. */}
          <Animated.View layout={TOAST_LAYOUT} style={[toastStyles.card, styles.toast]}>
            <View style={toastStyles.header}>
              {/* A press on a cut message opens it. A press on a short message dismisses it. */}
              <Touchable
                feedback="opacity"
                onPress={long ? toggle : close}
                accessibilityRole="button"
                accessibilityLabel={
                  entry.description ? `${entry.message}. ${entry.description}` : entry.message
                }
                accessibilityHint={pressHint(long, expanded)}
                accessibilityState={long ? { expanded } : undefined}
                style={styles.summary}
              >
                <ToastStatusIcon icon={KIND_ICONS[entry.kind]} tone={entry.kind} />
                <View style={toastStyles.heading}>
                  <CutText
                    text={entry.message}
                    variant="headline"
                    tone="label"
                    lines={TITLE_LINES}
                    expanded={expanded}
                    onCut={setTitleCut}
                  />
                </View>
              </Touchable>
              <ToastControls
                expanded={expanded}
                onToggle={long ? toggle : undefined}
                toggleLabels={{ expand: "Show the full message", collapse: "Show less" }}
                onClose={close}
                closeLabel="Dismiss message"
              />
            </View>
            {entry.description ? (
              // The details use the width under the controls. The header button reads them, so
              // assistive technology skips this second press area.
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={styles.details}
              >
                <Touchable
                  feedback="opacity"
                  onPress={long ? toggle : close}
                  style={toastStyles.textColumn}
                >
                  <CutText
                    text={entry.description}
                    variant="footnote"
                    tone="tertiary"
                    lines={DETAIL_LINES}
                    expanded={expanded}
                    onCut={setDetailCut}
                  />
                </Touchable>
              </View>
            ) : null}
            {entry.action ? (
              <View style={toastStyles.actions}>
                {/* A lone toast action is filled, as the desktop toast action. It closes the
                    toast first, as on the desktop, so a message that the action shows stays. */}
                <Button
                  label={entry.action.label}
                  variant="filled"
                  size="sm"
                  onPress={runAction}
                  style={toastStyles.flatAction}
                />
              </View>
            ) : null}
          </Animated.View>
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  );
}

function ToastStack({
  feedback,
  exits = true,
}: {
  feedback: FeedbackStore;
  exits?: boolean;
}): ReactElement | null {
  const messages = useStore(feedback.store, (state) => state.messages);
  const covered = useStore(feedback.store, toastsCoveredBy);
  const startupVisible = useStore(feedback.store, (state) => state.startupVisible);
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  // Open messages can be long. The stack scrolls above the composer, and leaves room for the
  // startup cards.
  const room = Math.max(0, height - insets.top - insets.bottom - TOP_BAR_CLEARANCE - 80);
  const maxHeight = startupVisible ? room * 0.35 : room;
  const { overflows, onContentSizeChange } = useStackOverflow(maxHeight);
  useEffect(() => () => feedback.setToastStackHeight(0), [feedback]);
  if (covered) return null;
  return (
    <View pointerEvents="box-none" style={[styles.host, { top: insets.top + TOP_BAR_CLEARANCE }]}>
      <ScrollView
        style={[toastStyles.stack, { maxHeight }, overflows ? null : toastStyles.stackFits]}
        contentContainerStyle={toastStyles.stackContent}
        onContentSizeChange={onContentSizeChange}
        onLayout={(event) => feedback.setToastStackHeight(event.nativeEvent.layout.height)}
        keyboardShouldPersistTaps="handled"
      >
        {/* The feedback store caps ordinary messages at three. */}
        {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list */}
        {messages.map((entry) => (
          <FeedbackToast
            key={entry.id}
            entry={entry}
            feedback={feedback}
            exits={exits}
            stackScrolls={overflows}
          />
        ))}
      </ScrollView>
    </View>
  );
}

/**
 * Short feedback for the user's own actions above all screens, as the desktop toasts: a card with
 * the icon of its kind, the message, and the details. It shows near the top on
 * both platforms, under the top bar, so it never covers the header controls, the composer, the
 * keyboard, or the tab bar. The close button, or a swipe up or to a side, dismisses it. A message
 * that the toast cuts opens with the chevron or a tap, and an open toast stays until a dismissal.
 * A tap on a short message dismisses it.
 *
 * iOS shows sheets and modals in their own view controllers above the root view. The toasts then
 * render in a window overlay, so they show above an open sheet. The overlay is not modal, so
 * VoiceOver still reaches the screen below. Gesture Handler attaches to the overlay by itself.
 *
 * On Android, a React Native `Modal` is its own window above the root view. While one is open,
 * its `ModalFeedbackHost` shows the toasts.
 */
export function FeedbackHost({ feedback }: { feedback: FeedbackStore }): ReactElement {
  const messages = useStore(feedback.store, (state) => state.messages);
  const inRoot = useStore(feedback.store, (state) => toastWindowOf(state) === null);
  const effects = messages.map((entry) => (
    <FeedbackEffects key={entry.id} entry={entry} feedback={feedback} />
  ));
  if (Platform.OS !== "ios") {
    return (
      <>
        {effects}
        {inRoot ? <ToastStack feedback={feedback} /> : null}
      </>
    );
  }
  return (
    <>
      {effects}
      <FullWindowOverlay unstable_accessibilityContainerViewIsModal={false}>
        <ToastStack feedback={feedback} />
      </FullWindowOverlay>
    </>
  );
}

function AndroidModalToasts(): ReactElement | null {
  const feedback = useFeedbackStore();
  const id = useId();
  useEffect(() => feedback.openWindow(id), [feedback, id]);
  const shown = useStore(feedback.store, (state) => toastWindowOf(state) === id);
  // A closing modal slides out with its window while the root shows its toasts at once. A toast
  // that faded out in that window read as a second toast, so the toasts of a modal do not fade.
  return shown ? <ToastStack feedback={feedback} exits={false} /> : null;
}

/**
 * The toasts of an open React Native `Modal`. Render it last in the gesture root of the modal. On
 * Android, the modal is its own window and covers the root view, so the newest open modal shows
 * the toasts. iOS shows them in a window overlay above every modal, so this renders nothing there.
 */
export function ModalFeedbackHost(): ReactElement | null {
  const feedback = useFeedbackStore();
  useLayoutEffect(() => feedback.coverStartup(), [feedback]);
  return Platform.OS === "ios" ? null : <AndroidModalToasts />;
}

/** Hides the toasts while a menu is open, so a toast never covers its first items. */
export function useMenuCoversToasts(open: boolean): void {
  const feedback = useFeedbackStore();
  useEffect(() => (open ? feedback.openMenu() : undefined), [feedback, open]);
}

const styles = StyleSheet.create((theme) => ({
  host: {
    position: "absolute",
    left: 0,
    right: 0,
    gap: theme.space.sm,
    alignItems: "center",
  },
  toast: { gap: theme.space.sm, padding: theme.space.md },
  summary: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.space.sm,
  },
  // The hidden copy of the full text has the width of the visible text.
  measure: { position: "absolute", top: 0, left: 0, right: 0, opacity: 0 },
  // The details sit 4 points under the title line.
  details: { marginTop: -(theme.space.sm - theme.space.xs) },
}));
