import { TOOL_GROUP_VISIBLE_CALLS_RANGE } from "@openducktor/contracts";
import type { ReactElement } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useDevicePreferences, useDevicePreferencesActions } from "@/app-shell/app-services";
import { type ThemePreference, themePreferenceSchema } from "@/device-data/device-records";
import { Callout } from "@/ui/callout";
import {
  AppVersionFooter,
  DividedCard,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "@/ui/settings-layout";
import { ConnectionBanner } from "@/host-session/connection-banner";
import { Button } from "@/ui/button";
import { SegmentedControl } from "@/ui/fields";
import { NumberStepper } from "@/ui/number-stepper";
import { useTabBarSpace } from "@/navigation/tab-bar/tab-bar-metrics";
import { appVersionLabel } from "@/platform/app-version";
import { Screen } from "@/ui/screen";

const APP_VERSION = appVersionLabel();

/** Short names, so the four choices fit one segmented control on a phone. */
const THEME_SEGMENT_LABELS = {
  system: "System",
  light: "Light",
  dark: "Dark",
  midnight: "Midnight",
} satisfies Record<ThemePreference, string>;

const THEME_OPTIONS = themePreferenceSchema.options.map((value) => ({
  value,
  label: THEME_SEGMENT_LABELS[value],
}));

/**
 * The settings tab: the device preferences, as the desktop Appearance and Chat settings
 * sections, and the app version. The host theme setting belongs to all clients of a host, so it
 * stays there.
 */
export default function SettingsScreen(): ReactElement {
  const tabBarSpace = useTabBarSpace({ automaticInsets: true });
  const preferences = useDevicePreferences((state) => state.preferences);
  const invalid = useDevicePreferences((state) => state.invalid);
  const { update, reset } = useDevicePreferencesActions();
  return (
    <Screen background="grouped" banner={false}>
      <ScrollView contentInsetAdjustmentBehavior="automatic">
        <ConnectionBanner />
        <View style={[styles.content, { paddingBottom: tabBarSpace }]}>
          {invalid ? (
            <Callout
              tone="warning"
              title={`${invalid.name} cannot be read`}
              message={invalid.message}
              action={
                <Button label="Reset Preferences" size="sm" variant="outline" onPress={reset} />
              }
            />
          ) : null}
          <SettingsSection
            title="Appearance"
            description="Choose how OpenDucktor looks on this device."
          >
            <DividedCard>
              <SettingsRow
                title="Theme"
                description="System follows the light or dark setting of this device. Light, Dark, and Midnight keep the chosen look."
              >
                <SegmentedControl
                  label="Theme"
                  options={THEME_OPTIONS}
                  value={preferences.theme}
                  onChange={(theme) => update({ theme })}
                />
              </SettingsRow>
            </DividedCard>
          </SettingsSection>
          <SettingsSection
            title="Sessions"
            description="Display settings for session transcripts on this device."
          >
            <DividedCard>
              <SettingsSwitchRow
                title="Show Thinking Messages"
                description="Thinking messages are hidden by default. Turn this on to show them in session transcripts."
                value={preferences.showReasoning}
                onValueChange={(showReasoning) => update({ showReasoning })}
              />
              <SettingsSwitchRow
                title="Group Tool Calls"
                description="Consecutive commands, file reads, searches, and other tool calls show as one group that you can fold. Turn this off to show each call as its own row."
                value={preferences.groupToolCalls}
                onValueChange={(groupToolCalls) => update({ groupToolCalls })}
              />
              <SettingsSwitchRow
                title="Collapse Finished Tool Calls"
                description="A group of tool calls folds once all its calls ended and the agent wrote after it. A group that you open stays open. Needs grouped tool calls."
                value={preferences.collapseFinishedToolCalls}
                disabled={!preferences.groupToolCalls}
                onValueChange={(collapseFinishedToolCalls) => update({ collapseFinishedToolCalls })}
              />
              <SettingsRow
                title="Visible Tool Calls in a Group"
                description="How many of its latest calls an open group shows."
                trailing={
                  <NumberStepper
                    label="Visible Tool Calls in a Group"
                    value={preferences.toolGroupVisibleCalls}
                    {...TOOL_GROUP_VISIBLE_CALLS_RANGE}
                    disabled={!preferences.groupToolCalls}
                    onValueChange={(toolGroupVisibleCalls) => update({ toolGroupVisibleCalls })}
                  />
                }
              />
            </DividedCard>
          </SettingsSection>
          <AppVersionFooter version={APP_VERSION} />
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: {
    width: "100%",
    maxWidth: theme.layout.readableWidth,
    alignSelf: "center",
    gap: theme.space.xxl,
    paddingHorizontal: theme.layout.screenPadding,
    paddingTop: theme.space.lg,
  },
}));
