import {
  type PropsWithChildren,
  type ReactElement,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
} from "react";
import { BackHandler, StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import {
  type AndroidPopoverWindow,
  closeAndroidPopover,
  createAndroidPopoverWindow,
  PopoverWindowContext,
  useAndroidPopoverWindow,
} from "./android-popover-window";

export function AndroidActivityPopovers({ children }: PropsWithChildren): ReactElement {
  const [window] = useState(createAndroidPopoverWindow);
  return (
    <AndroidPopoverLayer window={window} handlesHardwareBack>
      {children}
    </AndroidPopoverLayer>
  );
}

export function AndroidPopoverLayer({
  window,
  handlesHardwareBack = false,
  children,
}: PropsWithChildren<{
  window: AndroidPopoverWindow;
  handlesHardwareBack?: boolean;
}>): ReactElement {
  return (
    <PopoverWindowContext value={window}>
      <PopoverBackground window={window}>{children}</PopoverBackground>
      <PopoverForeground window={window} handlesHardwareBack={handlesHardwareBack} />
    </PopoverWindowContext>
  );
}

function PopoverBackground({
  window: { state, boundsRef },
  children,
}: PropsWithChildren<{ window: AndroidPopoverWindow }>): ReactElement {
  const covered = useStore(state, (popover) => popover !== null);
  return (
    <View
      ref={boundsRef}
      collapsable={false}
      style={styles.fill}
      importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
    >
      {children}
    </View>
  );
}

function PopoverForeground({
  window,
  handlesHardwareBack,
}: {
  window: AndroidPopoverWindow;
  handlesHardwareBack: boolean;
}): ReactElement | null {
  const popover = useStore(window.state);
  const open = popover !== null;
  useEffect(() => {
    if (!handlesHardwareBack || !open) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () =>
      closeAndroidPopover(window),
    );
    return () => subscription.remove();
  }, [handlesHardwareBack, open, window]);
  return popover ? <View style={StyleSheet.absoluteFill}>{popover.card}</View> : null;
}

export function AndroidPopoverSlot({
  card,
  close,
}: {
  card: ReactElement;
  close: () => void;
}): null {
  const window = useAndroidPopoverWindow();
  const id = useId();
  if (!window) throw new Error("Android popovers require an AndroidPopoverLayer.");
  const { state } = window;
  useLayoutEffect(() => {
    state.setState({ id, card, close }, true);
  }, [state, id, card, close]);
  useLayoutEffect(
    () => () => {
      if (state.getState()?.id === id) state.setState(null, true);
    },
    [state, id],
  );
  return null;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
