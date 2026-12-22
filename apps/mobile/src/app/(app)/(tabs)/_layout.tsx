import { Tabs } from "expo-router/js-tabs";
import type { ReactElement } from "react";
import { Platform } from "react-native";
import { NeedsYouCountProvider } from "@/features/sessions/needs-you-count";
import { AttachedBackContext } from "@/navigation/swipe-back";
import { AppTabBar } from "@/navigation/tab-bar/app-tab-bar";
import { NavigationRailContext } from "@/navigation/tab-bar/navigation-rail-context";
import { useCompactHeight } from "@/ui/window-metrics";

// Sessions is the first tab after a connection, and Back from another tab returns to it.
export const unstable_settings = { initialRouteName: "(sessions)" };

const renderTabBar = (props: Parameters<typeof AppTabBar>[0]): ReactElement => (
  <AppTabBar {...props} />
);

/**
 * Sessions, Tasks, Host, and Settings, with the create button in the middle of the bar. A low
 * window, such as a phone in landscape, shows the tabs in a rail on the left edge instead. Each
 * tab keeps its own stack. A tab switch shows the other tab at once, without a transition.
 */
export default function TabsLayout(): ReactElement {
  const compact = useCompactHeight();
  return (
    // The attached back state belongs to the app stack, so a push does not render the tab stacks.
    <AttachedBackContext value={null}>
      <NeedsYouCountProvider>
        <NavigationRailContext value={compact}>
          <Tabs
            tabBar={renderTabBar}
            backBehavior="initialRoute"
            screenOptions={{
              headerShown: false,
              animation: "none",
              tabBarPosition: compact ? "left" : "bottom",
            }}
          >
            <Tabs.Screen name="(sessions)" options={{ title: "Sessions" }} />
            {/* iOS preloads Tasks after Sessions shows. Android mounts Tasks early for its first tab switch. */}
            <Tabs.Screen name="(tasks)" options={{ title: "Tasks", lazy: Platform.OS === "ios" }} />
            <Tabs.Screen name="(host)" options={{ title: "Host" }} />
            <Tabs.Screen name="(settings)" options={{ title: "Settings" }} />
          </Tabs>
        </NavigationRailContext>
      </NeedsYouCountProvider>
    </AttachedBackContext>
  );
}
