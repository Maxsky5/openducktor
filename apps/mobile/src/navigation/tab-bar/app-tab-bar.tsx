import type { BottomTabBarProps } from "expo-router/js-tabs";
import { useFocusEffect } from "expo-router/react-navigation";
import { memo, type ReactElement, useCallback, useLayoutEffect, useMemo } from "react";
import { useWindowDimensions, View } from "react-native";
import { useKeyboardContext } from "react-native-keyboard-controller";
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { StyleSheet } from "react-native-unistyles";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { useAppTheme } from "@/theme/app-theme-context";
import { useCompactHeight } from "@/ui/window-metrics";
import { CreateButton } from "./create-button";
import { CreateFan } from "./create-fan";
import { replacementOfHiddenTab } from "./hidden-tabs";
import { NavigationRail } from "./navigation-rail";
import {
  CRADLE_DEPTH,
  CRADLE_HALF_WIDTH,
  CREATE_HIT_SLOP,
  CREATE_RISE,
  TAB_BAR,
  tabBarEdgePath,
  tabBarPath,
} from "./tab-bar-geometry";
import { TabButtons } from "./tab-button";
import { TAB_ROW_ROLE, useTabPress } from "./tab-route";
import { useCreateFan } from "./use-create-fan";

/** The room above the top edge of the bar for its hairline. */
const EDGE_ROOM = 1;

const TabBarSurface = memo(function TabBarSurface({
  width,
  surfaceHeight,
  fillColor,
  borderColor,
  strokeWidth,
}: {
  width: number;
  surfaceHeight: number;
  fillColor: string;
  borderColor: string;
  strokeWidth: number;
}): ReactElement {
  const paths = useMemo(
    () => ({ fill: tabBarPath(width, surfaceHeight), edge: tabBarEdgePath(width) }),
    [surfaceHeight, width],
  );
  return (
    <Svg
      pointerEvents="none"
      width={width}
      height={surfaceHeight + EDGE_ROOM}
      viewBox={`0 ${-EDGE_ROOM} ${width} ${surfaceHeight + EDGE_ROOM}`}
      style={styles.surface}
    >
      <Path d={paths.fill} fill={fillColor} />
      <Path d={paths.edge} fill="none" stroke={borderColor} strokeWidth={strokeWidth} />
    </Svg>
  );
});
/**
 * The tabs: a bar on the bottom edge, or a rail on the left edge of a low window, such as a phone
 * in landscape, so the screens keep their height. The tabs layout sets the matching
 * `tabBarPosition`. When the selected workspace has no Tasks tab, Sessions takes its place in the
 * same frame.
 */
export function AppTabBar(props: BottomTabBarProps): ReactElement {
  const { state, navigateToTab } = props;
  const { selectedWorkspace } = useMobileWorkspaces();
  const replacement = replacementOfHiddenTab(state, selectedWorkspace);
  useLayoutEffect(() => {
    if (replacement) navigateToTab(replacement);
  }, [navigateToTab, replacement]);
  return useCompactHeight() ? <NavigationRail {...props} /> : <BottomTabBar {...props} />;
}

/**
 * The bottom bar: a full-width surface on the bottom edge, with Sessions and Tasks on the left,
 * Host and Settings on the right, and the create button in a cradle in the middle. The surface
 * goes under the Android navigation buttons. The create button opens New Task, New Session, and
 * Import on an arc over the screen. No project has no Tasks tab, and its create button opens a new
 * session. The bar hides while the keyboard of a tab shows.
 */
function BottomTabBar({ state, descriptors, emitter, navigateToTab }: BottomTabBarProps) {
  const theme = useAppTheme();
  const { width } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const surfaceHeight = TAB_BAR.height + bottom;
  // Android can replace the activity on a font change without sending a keyboard hide event.
  // The keyboard height belongs to the current window.
  const { height: keyboardHeight } = useKeyboardContext().reanimated;
  // Only a keyboard that opens over a tab hides the bar. A keyboard that still closes after Back
  // from a pushed screen does not, so the bar slides in with its tab.
  const tabsFocused = useSharedValue(true);
  const hidden = useSharedValue(false);
  useFocusEffect(
    useCallback(() => {
      tabsFocused.set(true);
      return () => tabsFocused.set(false);
    }, [tabsFocused]),
  );
  useAnimatedReaction(
    () => keyboardHeight.get() !== 0,
    (shows, showed) => {
      if (!shows) hidden.set(false);
      else if (!showed && tabsFocused.get()) hidden.set(true);
    },
  );
  const visibility = useAnimatedStyle(() => ({ display: hidden.get() ? "none" : "flex" }));
  const { progress, open, menuMounted, createsSession, close, toggle } = useCreateFan();

  const pressTab = useTabPress({ state, emitter, navigateToTab }, { open, close });

  return (
    <>
      {menuMounted ? <CreateFan placement="bottom" progress={progress} onClose={close} /> : null}
      {/* The bar stays mounted while the keyboard hides it. A sheet that closes with the keyboard,
          such as Rename Chat, then does not mount the whole bar in the frame of its close. */}
      <Animated.View pointerEvents="box-none" style={[styles.dock, visibility]}>
        {/* The bar takes the touches under its cradle, also in the bottom safe area, so a tap
            there never reaches a row behind the bar. The surface draws over it. A view needs a
            background to stop the touch on Android. */}
        <View style={styles.touchShield} />
        {/* The view box starts one point above the bar, so the hairline of the top edge shows
            in full. */}
        <TabBarSurface
          width={width}
          surfaceHeight={surfaceHeight}
          fillColor={theme.colors.surface}
          borderColor={theme.colors.border}
          strokeWidth={theme.hairline}
        />
        <View accessibilityRole={TAB_ROW_ROLE} style={styles.row}>
          <TabButtons
            state={state}
            descriptors={descriptors}
            progress={progress}
            placement="bottom"
            onPressTab={pressTab}
            createSlot={<View style={styles.createSlot} />}
          />
        </View>
        <View pointerEvents="box-none" style={styles.createAnchor}>
          <CreateButton
            open={open}
            createsSession={createsSession}
            progress={progress}
            hitSlop={CREATE_HIT_SLOP}
            onPress={toggle}
          />
        </View>
      </Animated.View>
    </>
  );
}

const styles = StyleSheet.create((theme, runtime) => ({
  dock: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: CREATE_RISE,
    paddingBottom: runtime.insets.bottom,
  },
  touchShield: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    top: CREATE_RISE + CRADLE_DEPTH,
    backgroundColor: theme.colors.surface,
  },
  surface: { position: "absolute", left: 0, top: CREATE_RISE - EDGE_ROOM },
  // A tablet keeps the tabs at phone width, centered on the cradle. The side insets stay equal,
  // so the cradle stays in the middle of the row. The outer tabs reach the screen edges, so a tap
  // at an edge selects them.
  row: {
    width: "100%",
    maxWidth: TAB_BAR.maxRowWidth + 2 * Math.max(runtime.insets.left, runtime.insets.right),
    alignSelf: "center",
    height: TAB_BAR.height,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: Math.max(runtime.insets.left, runtime.insets.right),
  },
  createSlot: { width: 2 * CRADLE_HALF_WIDTH },
  // The anchor reaches the bottom of the row, so the touch slop of the button under it stays
  // inside its parent. iOS finds no touch target outside the bounds of a parent.
  createAnchor: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: CREATE_RISE + TAB_BAR.height,
    alignItems: "center",
  },
}));
