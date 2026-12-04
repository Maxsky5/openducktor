import { type NativeStackNavigationOptions, Stack } from "expo-router";
import {
  isActionHandled,
  StackActions,
  useNavigation,
  useNavigationState,
  useRoute,
} from "expo-router/react-navigation";
import {
  type ComponentProps,
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { AccessibilityInfo, Platform } from "react-native";
import {
  getAttachedTaskRouteKeys,
  scopeTaskChangesPreload,
  TASK_DETAILS_SCREEN,
} from "@/navigation/android-task-stack";
import {
  choiceSheetOptions,
  compactSheetOptions,
  fullSheetOptions,
  sheetOptions,
} from "@/navigation/sheet-options";
import { isPushedScreen } from "@/navigation/pushed-screens";
import { useNativeStackTheme } from "@/navigation/stack-theme";
import { screenLayout } from "@/navigation/screen-layout";
import { withAndroidHeader } from "@/navigation/stack-header";
import { AttachedBackContext, useSwipeBackNativeProps } from "@/navigation/swipe-back";
import { WorkspaceModelCatalogs } from "@/composition/workspace-model-catalogs";
import { sessionRouteOptions } from "@/features/session/header/session-route-options";
import {
  createToolCallSources,
  ToolCallSourcesProvider,
} from "@/features/session/transcript/tool-call-sources";
import { useAppTheme } from "@/theme/app-theme-context";
import { ConfirmDialogHost } from "@/ui/confirm-dialog";

const detailScreenAnimations = Platform.select<NativeStackNavigationOptions>({
  android: { animation: "fade" },
  ios: { animation: "simple_push", animationDuration: 110 },
});

const scopeTaskStack: NonNullable<ComponentProps<typeof Stack>["UNSTABLE_router"]> = (router) => ({
  getStateForAction(state, action, options) {
    const result = router.getStateForAction(state, action, options);
    if (!isActionHandled(result)) return result;
    const next = scopeTaskChangesPreload(result.state);
    if (next === result.state) return result;
    const affectedRouteKey = next.routes.some((route) => route.key === result.affectedRouteKey)
      ? result.affectedRouteKey
      : next.routes[next.index]?.key;
    return { ...result, state: next, affectedRouteKey };
  },
  getStateForRouteFocus(state, key) {
    return scopeTaskChangesPreload(router.getStateForRouteFocus(state, key));
  },
});

/** The tabs, plus sheets that open above any tab. */
export default function AppLayout(): ReactElement {
  const theme = useNativeStackTheme();
  const { colors } = useAppTheme();
  const swipeBack = useSwipeBackNativeProps(isPushedScreen);
  const navigation = useNavigation();
  const { key: layoutKey } = useRoute();
  const stack = useNavigationState((state) =>
    Platform.OS === "android"
      ? state.routes.find((route) => route.key === layoutKey)?.state
      : undefined,
  );
  const activeIndex = stack?.index ?? 0;
  const topKey = stack?.routes[activeIndex]?.key;
  const belowKey = stack?.routes[activeIndex - 1]?.key;
  const routes = stack?.routes;
  const attachedRoutes = useMemo(
    () => getAttachedTaskRouteKeys(routes ?? [], activeIndex),
    [activeIndex, routes],
  );
  const dismiss = useCallback(
    (key: string) => {
      const currentStack = navigation
        .getState()
        ?.routes.find((route) => route.key === layoutKey)?.state;
      if (!currentStack?.key || currentStack.routes[currentStack.index ?? 0]?.key !== key) {
        return false;
      }
      navigation.dispatchSync({ ...StackActions.pop(), source: key, target: currentStack.key });
      return true;
    },
    [layoutKey, navigation],
  );
  const attachedBack = useMemo(
    () => (topKey && belowKey && attachedRoutes.has(topKey) ? { topKey, belowKey, dismiss } : null),
    [attachedRoutes, belowKey, dismiss, topKey],
  );
  const [reducedMotion, setReducedMotion] = useState(true);
  const detailScreenOptions =
    Platform.OS === "ios" && reducedMotion ? undefined : detailScreenAnimations;
  const taskScreenOptions =
    Platform.OS === "ios" && detailScreenOptions
      ? { ...detailScreenOptions, animationDuration: 60, animationMatchesGesture: true }
      : detailScreenOptions;
  const sessionScreenOptions =
    Platform.OS === "ios" && detailScreenOptions
      ? { ...detailScreenOptions, animationDuration: 45 }
      : detailScreenOptions;
  const changesScreenOptions =
    Platform.OS === "ios" && detailScreenOptions
      ? { ...detailScreenOptions, animation: "none" as const }
      : detailScreenOptions;
  const screenOptions = useCallback(
    (props: {
      route: { key?: string | undefined; name: string };
    }): NativeStackNavigationOptions => {
      const options = withAndroidHeader(theme, isPushedScreen)(props);
      if (!props.route.key || !attachedRoutes.has(props.route.key)) return options;
      // Keep the underlying fragment attached while Expo still treats the route as a push.
      return {
        ...options,
        unstable_nativeProps: {
          ...options.unstable_nativeProps,
          stackPresentation: "transparentModal",
        },
      };
    },
    [attachedRoutes, theme],
  );
  const [toolCallSources] = useState(createToolCallSources);
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReducedMotion,
    );
    void AccessibilityInfo.isReduceMotionEnabled().then(setReducedMotion, (cause: unknown) => {
      console.error("Could not read the system Reduce Motion setting.", cause);
    });
    return () => subscription.remove();
  }, []);
  return (
    <ConfirmDialogHost scope="navigation">
      <ToolCallSourcesProvider value={toolCallSources}>
        <WorkspaceModelCatalogs />
        <AttachedBackContext value={attachedBack}>
          <Stack
            {...(Platform.OS === "android" ? { UNSTABLE_router: scopeTaskStack } : undefined)}
            screenOptions={screenOptions}
            screenLayout={screenLayout}
            unstable_nativeProps={
              attachedBack ? { ...swipeBack, currentScreenId: attachedBack.topKey } : swipeBack
            }
          >
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen
              name="session"
              options={(props) => ({ ...sessionScreenOptions, ...sessionRouteOptions(props) })}
            />
            <Stack.Screen name={TASK_DETAILS_SCREEN} options={taskScreenOptions} />
            <Stack.Screen name="work/changes" options={changesScreenOptions} />
            <Stack.Screen
              name="work/files"
              options={Platform.OS === "android" ? detailScreenOptions : undefined}
            />
            <Stack.Screen name="work/file" options={detailScreenOptions} />
            <Stack.Screen name="work/documents" options={detailScreenOptions} />
            <Stack.Screen name="work/terminal" options={{ animation: "none" }} />
            <Stack.Screen name="workspace-switcher" options={sheetOptions("Workspaces")} />
            <Stack.Screen name="new-task" options={fullSheetOptions("New Task")} />
            <Stack.Screen name="edit-task" options={fullSheetOptions("Edit Task")} />
            <Stack.Screen name="import-issues" options={fullSheetOptions("Import Issues")} />
            <Stack.Screen name="start-session" options={fullSheetOptions("Start Session")} />
            <Stack.Screen name="approve-task" options={fullSheetOptions("Approve Task")} />
            <Stack.Screen name="request-changes" options={fullSheetOptions("Request Changes")} />
            <Stack.Screen name="new-chat" options={{ title: "New Session" }} />
            <Stack.Screen name="rename-chat" options={compactSheetOptions(colors.surface)} />
            <Stack.Screen name="archive-chat" options={compactSheetOptions(colors.surface)} />
            <Stack.Screen name="fork-chat" options={fullSheetOptions("Fork Session")} />
            <Stack.Screen name="composer-options" options={choiceSheetOptions("Message Options")} />
            <Stack.Screen name="add-host" options={compactSheetOptions(colors.surface)} />
            <Stack.Screen
              name="scan-host"
              options={{
                presentation: "fullScreenModal",
                title: "Scan QR Code",
                headerShown: false,
              }}
            />
          </Stack>
        </AttachedBackContext>
      </ToolCallSourcesProvider>
    </ConfirmDialogHost>
  );
}
