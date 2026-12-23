import { useNavigation } from "expo-router";
import type { ReactElement, ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { IconButton } from "@/ui/icon-button";
import { ScreenTopChrome } from "@/ui/screen";
import { closeScreen } from "./close-screen";
import { useSwipeBackRequest } from "./swipe-back-detector";

/**
 * The Android bar of `StackHeader` for a screen that draws it in its own content, inside `<Screen inlineHeader>`. The
 * first frame then shows the full bar, and a header change does not render the navigator again.
 */
export function InlineStackHeader({
  title,
  right,
  onBack,
}: {
  title: ReactNode;
  right?: ReactNode;
  /** Replaces the back action, such as to close a child session that shares the route. */
  onBack?: () => void;
}): ReactElement {
  const theme = useAppTheme();
  const { top } = useSafeAreaInsets();
  const navigation = useNavigation();
  const requestSwipeBack = useSwipeBackRequest();
  const back = (): void => {
    if (!requestSwipeBack?.()) closeScreen(navigation);
  };
  return (
    <>
      <View style={{ paddingTop: top, backgroundColor: theme.colors.background }}>
        <HeaderRow title={title} onBack={onBack ?? back}>
          {right}
        </HeaderRow>
      </View>
      <ScreenTopChrome />
    </>
  );
}

/** One bar: the back arrow of a screen that can go back, the title, and the right items. */
export function HeaderRow({
  title,
  onBack,
  children,
}: {
  title: ReactNode;
  onBack: (() => void) | null;
  children: ReactNode;
}): ReactElement {
  return (
    <View style={styles.row}>
      {onBack ? (
        <View style={styles.navigation}>
          <IconButton
            icon="arrow-left"
            size={24}
            accessibilityLabel="Navigate up"
            onPress={onBack}
          />
        </View>
      ) : null}
      <View style={styles.title}>{title}</View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The Material toolbar: 56 high, a 56 wide navigation control, and 16 at the end.
  row: {
    height: 56,
    flexDirection: "row",
    alignItems: "center",
    paddingEnd: theme.space.lg,
    gap: theme.space.xs,
  },
  navigation: { width: 56, alignItems: "center" },
  title: { flex: 1, minWidth: 0, paddingStart: theme.space.lg },
}));
