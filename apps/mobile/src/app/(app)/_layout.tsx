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
  type PropsWithChildren,
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { z } from "zod";
import {
  attachedTaskStackSnapshot,
  dropSessionPreloadAction,
  dropSessionPreloadUnlessSameParams,
  parseAttachedTaskStackSnapshot,
  scopePreloadedRoutes,
  SESSION_SCREEN,
  sessionOpenSchema,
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
import { sessionRouteReplacesDraft } from "@/features/session/session-route";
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

const routeTitleSchema = z.object({ title: z.string().optional() });

const readRouteTitle = (route: { params?: object | undefined }, fallback: string): string => {
  const parsed = routeTitleSchema.safeParse(route.params ?? {});
  const title = parsed.success ? parsed.data.title?.trim() : undefined;
  return title && title.length > 0 ? title : fallback;
};

const scopePreloads: NonNullable<ComponentProps<typeof Stack>["UNSTABLE_router"]> = (router) => ({
  getStateForAction(state, action, options) {
    if (action.type === dropSessionPreloadAction.type) {
      return {
        state: dropSessionPreloadUnlessSameParams(state, null),
        affectedRouteKey: state.routes[state.index]?.key,
      };
    }
    const open = sessionOpenSchema.safeParse(action);
    const current = open.success
      ? dropSessionPreloadUnlessSameParams(state, open.data.payload.params)
      : state;
    const result = router.getStateForAction(current, action, options);
    if (!isActionHandled(result)) return result;
    const next = scopePreloadedRoutes(result.state);
    if (next === result.state) return result;
    const affectedRouteKey = next.routes.some((route) => route.key === result.affectedRouteKey)
      ? result.affectedRouteKey
      : next.routes[next.index]?.key;
    return { ...result, state: next, affectedRouteKey };
  },
  getStateForRouteFocus(state, key) {
    return scopePreloadedRoutes(router.getStateForRouteFocus(state, key));
  },
});

/**
 * The app stack with its Android back state. `useNavigationState` renders its caller on each
 * navigation, so the state reads stay here and a push does not render `AppLayout`.
 */
function AppStack({ children }: PropsWithChildren): ReactElement {
  const theme = useNativeStackTheme();
  // A horizontal drag in the browser can select text or move a page element.
  const swipeBack = useSwipeBackNativeProps(
    (name) => name !== "work/browser" && isPushedScreen(name),
  );
  const navigation = useNavigation();
  const { key: layoutKey } = useRoute();
  const attachedSnapshot = useNavigationState((state) => {
    if (Platform.OS !== "android") return "";
    const stack = state.routes.find((route) => route.key === layoutKey)?.state;
    return attachedTaskStackSnapshot(stack?.routes, stack?.index ?? 0);
  });
  const { attachedRoutes, topKey, belowKey } = useMemo(
    () => parseAttachedTaskStackSnapshot(attachedSnapshot),
    [attachedSnapshot],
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
  const baseScreenOptions = useMemo(() => withAndroidHeader(theme, isPushedScreen), [theme]);
  const screenOptions = useCallback(
    (props: {
      route: { key?: string | undefined; name: string; params?: object | undefined };
    }): NativeStackNavigationOptions => {
      const options = baseScreenOptions(props);
      if (!props.route.key || !attachedRoutes.has(props.route.key)) return options;
      // Keep the underlying fragment attached while Expo still treats the route as a push. Expo
      // gives a preloaded route no animation, and the native screen starts its slide before it reads
      // a new animation. So a session names its slide in props that its push does not change.
      return {
        ...options,
        unstable_nativeProps: {
          ...options.unstable_nativeProps,
          stackPresentation: "transparentModal",
          ...(props.route.name === SESSION_SCREEN && {
            stackAnimation: sessionRouteReplacesDraft(props.route) ? "none" : "ios_from_right",
          }),
        },
      };
    },
    [attachedRoutes, baseScreenOptions],
  );
  return (
    <AttachedBackContext value={attachedBack}>
      <Stack
        {...(Platform.OS === "android" ? { UNSTABLE_router: scopePreloads } : undefined)}
        screenOptions={screenOptions}
        screenLayout={screenLayout}
        unstable_nativeProps={
          attachedBack ? { ...swipeBack, currentScreenId: attachedBack.topKey } : swipeBack
        }
      >
        {children}
      </Stack>
    </AttachedBackContext>
  );
}

/** The session screen draws its Android bar itself, so its first frame has the full header. */
const sessionScreenAnimations = Platform.select<NativeStackNavigationOptions>({
  android: { headerShown: false },
  ios: { ...detailScreenAnimations, animationDuration: 45 },
});

/** The tabs, plus sheets that open above any tab. */
export default function AppLayout(): ReactElement {
  const { colors, scheme } = useAppTheme();
  const initialReducedMotion = useReducedMotion();
  const [reducedMotion, setReducedMotion] = useState(initialReducedMotion);
  const detailScreenOptions =
    Platform.OS === "ios" && reducedMotion ? undefined : detailScreenAnimations;
  const taskScreenOptions =
    Platform.OS === "ios" && detailScreenOptions
      ? { ...detailScreenOptions, animationDuration: 60, animationMatchesGesture: true }
      : detailScreenOptions;
  const sessionScreenOptions =
    Platform.OS === "ios" && reducedMotion ? undefined : sessionScreenAnimations;
  // Tool details and HTML previews keep the live session attached on Android so the native
  // ease-out slide runs over the already-drawn transcript with zero fragment re-attach pause.
  const toolOverlayAnimations = Platform.OS === "android" ? undefined : detailScreenOptions;
  const toolCallOptions = useCallback(
    ({ route }: { route: { params?: object | undefined } }): NativeStackNavigationOptions => ({
      ...toolOverlayAnimations,
      title: readRouteTitle(route, "Tool Call"),
    }),
    [toolOverlayAnimations],
  );
  const htmlPreviewOptions = useCallback(
    ({ route }: { route: { params?: object | undefined } }): NativeStackNavigationOptions => ({
      ...toolOverlayAnimations,
      title: readRouteTitle(route, "HTML Preview"),
    }),
    [toolOverlayAnimations],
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
        <AppStack>
          <Stack.Screen
            name="(tabs)"
            options={{
              headerShown: false,
              ...(Platform.OS === "ios" && {
                statusBarStyle: scheme === "dark" ? "light" : "dark",
              }),
            }}
          />
          <Stack.Screen
            name={SESSION_SCREEN}
            options={(props) => ({ ...sessionScreenOptions, ...sessionRouteOptions(props) })}
          />
          <Stack.Screen name="tool-call" options={toolCallOptions} />
          <Stack.Screen name="html-preview" options={htmlPreviewOptions} />
          <Stack.Screen name={TASK_DETAILS_SCREEN} options={taskScreenOptions} />
          <Stack.Screen name="work/file" options={detailScreenOptions} />
          <Stack.Screen name="work/documents" options={detailScreenOptions} />
          <Stack.Screen name="work/browser" options={{ headerShown: false }} />
          <Stack.Screen name="work/terminal" options={{ animation: "none" }} />
          <Stack.Screen name="workspace-switcher" options={sheetOptions("Workspaces")} />
          <Stack.Screen name="link-runner" options={fullSheetOptions("Link another runner")} />
          <Stack.Screen name="new-task" options={fullSheetOptions("New Task")} />
          <Stack.Screen name="edit-task" options={fullSheetOptions("Edit Task")} />
          <Stack.Screen name="import-issues" options={fullSheetOptions("Import Issues")} />
          <Stack.Screen name="start-session" options={fullSheetOptions("Start Session")} />
          <Stack.Screen name="approve-task" options={fullSheetOptions("Approve Task")} />
          <Stack.Screen name="request-changes" options={fullSheetOptions("Request Changes")} />
          <Stack.Screen name="new-chat" options={{ title: "New Session" }} />
          <Stack.Screen name="rename-chat" options={compactSheetOptions(colors.surface)} />
          <Stack.Screen name="archive-chat" options={compactSheetOptions(colors.surface)} />
          <Stack.Screen name="session-card" options={compactSheetOptions(colors.surface)} />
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
        </AppStack>
      </ToolCallSourcesProvider>
    </ConfirmDialogHost>
  );
}
