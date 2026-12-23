import { requireNativeView } from "expo";
import { useFeedbackStore } from "@/app-shell/app-services";
import {
  memo,
  type ReactElement,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Modal, type ModalProps, Platform, View, type ViewProps } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { scheduleOnRN } from "react-native-worklets";
import { ModalFeedbackHost } from "@/feedback/feedback-host";
import { useAppTheme } from "@/theme/app-theme-context";
import { motion } from "@/theme/tokens";
import { AndroidPopoverLayer } from "./android-popover-layer";
import { closeAndroidPopover, createAndroidPopoverWindow } from "./android-popover-window";
import { ModalSystemBars } from "./app-system-bars";
import { useModalPresence } from "./use-modal-presence";

type ModalWindowProps = Omit<ModalProps, "visible" | "onShow"> & {
  visible: boolean;
  onShow?: (() => void) | undefined;
};

const SheetWindowHost =
  Platform.OS === "ios" ? requireNativeView<ViewProps>("OpenDucktorSheetHost") : View;

/** Uses native iOS presentation and a short UI-thread fade in an Android window. */
export function ModalWindow({
  onDismiss,
  separateIOSWindow,
  ...props
}: ModalWindowProps & { separateIOSWindow?: boolean | undefined }): ReactElement | null {
  const feedback = useFeedbackStore();
  const release = useRef<(() => void) | undefined>(undefined);
  const releaseWindow = useCallback(() => {
    release.current?.();
    release.current = undefined;
  }, []);
  useLayoutEffect(() => {
    if (props.visible && !release.current) release.current = feedback.openNativeModal();
  }, [feedback, props.visible]);
  useLayoutEffect(() => releaseWindow, [releaseWindow]);
  const dismissed = useCallback(() => {
    releaseWindow();
    onDismiss?.();
  }, [onDismiss, releaseWindow]);
  if (Platform.OS !== "ios") return <AndroidModalWindow {...props} onDismiss={dismissed} />;
  return <IosModalWindow {...props} separateIOSWindow={separateIOSWindow} onDismiss={dismissed} />;
}

function IosModalWindow({
  visible,
  onDismiss,
  separateIOSWindow,
  children,
  ...props
}: ModalWindowProps & { separateIOSWindow?: boolean | undefined }): ReactElement | null {
  const { mounted, cycle, exited } = useModalPresence(visible, { onDismiss });
  // Keep closed modals unmounted so idle sheets on a screen hold no native Modal or SafeAreaProvider.
  if (!mounted) return null;
  const Host = separateIOSWindow ? SheetWindowHost : View;
  // UIKit presents the content in a separate view. The host left behind must never cover the screen.
  return (
    <Host pointerEvents="none" style={styles.modalHost}>
      <Modal
        supportedOrientations={["portrait", "portrait-upside-down", "landscape"]}
        {...props}
        visible={visible}
        onDismiss={() => exited(cycle)}
      >
        <SafeAreaProvider>
          <GestureHandlerRootView style={styles.fill}>
            <ModalContent visible={visible}>{children}</ModalContent>
            {visible ? <ModalFeedbackHost /> : null}
          </GestureHandlerRootView>
        </SafeAreaProvider>
      </Modal>
    </Host>
  );
}

function AndroidModalWindow({
  visible,
  onShow,
  onDismiss,
  onRequestClose,
  children,
  ...props
}: ModalWindowProps): ReactElement | null {
  const theme = useAppTheme();
  const [popoverWindow] = useState(createAndroidPopoverWindow);
  const { mounted, cycle, entered, exited } = useModalPresence(visible, { onShow, onDismiss });
  const entering = useMemo(
    () =>
      FadeIn.duration(motion.base)
        .easing(motion.easeOutCurve)
        .reduceMotion(ReduceMotion.System)
        .withCallback((finished) => {
          "worklet";
          if (finished) scheduleOnRN(entered, cycle);
        }),
    [cycle, entered],
  );
  const exiting = useMemo(
    () =>
      FadeOut.duration(motion.fast)
        .easing(motion.easeOutCurve)
        .reduceMotion(ReduceMotion.System)
        .withCallback((finished) => {
          "worklet";
          if (finished) scheduleOnRN(exited, cycle);
        }),
    [cycle, exited],
  );
  if (!mounted) return null;
  return (
    <Modal
      {...props}
      visible={mounted}
      animationType="none"
      onRequestClose={(event) => {
        if (!closeAndroidPopover(popoverWindow)) onRequestClose?.(event);
      }}
    >
      <GestureHandlerRootView style={styles.fill}>
        <ModalSystemBars icons={theme.scheme === "dark" ? "light" : "dark"} />
        <AndroidPopoverLayer window={popoverWindow}>
          {/* Android drops a hidden Modal's views before its window closes. Keep the window until
              Reanimated has faded the last native content, including a form the caller has cleared. */}
          {visible ? (
            <Animated.View
              key={cycle}
              collapsable={false}
              entering={entering}
              exiting={exiting}
              style={styles.fill}
            >
              {children}
            </Animated.View>
          ) : null}
          {visible ? <ModalFeedbackHost /> : null}
        </AndroidPopoverLayer>
      </GestureHandlerRootView>
    </Modal>
  );
}

// Keep closing content without keeping its toast host, so new toasts go to the screen below.
const ModalContent = memo(
  function ModalContent({ children }: Pick<ModalWindowProps, "visible" | "children">) {
    return <>{children}</>;
  },
  (_previous, next) => !next.visible,
);

const styles = StyleSheet.create({
  fill: { flex: 1 },
  modalHost: { position: "absolute", width: 0, height: 0 },
});
