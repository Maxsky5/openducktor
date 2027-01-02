import { Stack } from "expo-router";
import type { ReactElement } from "react";
import { rootScreenOptions, useNativeStackTheme } from "@/navigation/stack-theme";
import { screenLayout } from "@/navigation/screen-layout";
import { useIsDemo } from "@/host-session/active-session-context";
import { useAndroidHeaderOptions } from "@/navigation/stack-header";
import { useSwipeBackNativeProps } from "@/navigation/swipe-back";

export const unstable_settings = { initialRouteName: "host/index" };

/** The host tab: the saved hosts and the connection of this device, then its diagnostics. */
export default function HostLayout(): ReactElement {
  const demo = useIsDemo();
  const screenOptions = useAndroidHeaderOptions(useNativeStackTheme("grouped"));
  return (
    <Stack
      screenOptions={screenOptions}
      screenLayout={screenLayout}
      unstable_nativeProps={useSwipeBackNativeProps()}
    >
      <Stack.Screen name="host/index" options={{ ...rootScreenOptions(demo), title: "Host" }} />
      <Stack.Screen name="host/models" options={{ title: "Models" }} />
      <Stack.Screen name="host/runners" options={{ title: "Runners" }} />
      <Stack.Screen name="host/runner" options={{ title: "Runner" }} />
      <Stack.Screen name="host/runner-repository" options={{ title: "Repository" }} />
      <Stack.Screen name="host/diagnostics" options={{ title: "Diagnostics" }} />
    </Stack>
  );
}
