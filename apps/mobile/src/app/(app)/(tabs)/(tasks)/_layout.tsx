import { Stack } from "expo-router";
import type { ReactElement } from "react";
import { useNativeStackTheme } from "@/navigation/stack-theme";
import { screenLayout } from "@/navigation/screen-layout";
import { useAndroidHeaderOptions } from "@/navigation/stack-header";
import { useSwipeBackNativeProps } from "@/navigation/swipe-back";

/** The Tasks tab: the task board of the selected workspace. */
export default function TasksLayout(): ReactElement {
  const screenOptions = useAndroidHeaderOptions(useNativeStackTheme());
  return (
    <Stack
      screenOptions={screenOptions}
      screenLayout={screenLayout}
      unstable_nativeProps={useSwipeBackNativeProps()}
    />
  );
}
