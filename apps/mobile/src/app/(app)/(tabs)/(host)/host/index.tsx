import { runnerAvailabilitySummary } from "@openducktor/frontend-core/connection/runner-selection";
import { RunnerIcon } from "@/features/runners/runner-field";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { Stack, useRouter } from "expo-router";
import { type ReactElement, useCallback } from "react";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { StyleSheet } from "react-native-unistyles";
import { useHostSessionState } from "@/app-shell/app-services";
import { diagnosticsSummaryPresentation } from "@/features/diagnostics/diagnostics-presentation";
import { useDiagnosticsModel } from "@/features/diagnostics/use-diagnostics-model";
import { DividedCard, SettingsIconTile, SettingsRow, SettingsSection } from "@/ui/settings-layout";
import { StatusPill } from "@/ui/status-pill";
import { useActiveSession, useCommandGate } from "@/host-session/active-session-context";
import { SavedHostsList } from "@/hosts/saved-hosts-list";
import { DemoHostSection } from "@/features/demo/demo-host-section";
import { TryDemoSection } from "@/features/demo/try-demo-section";
import { useDemoNotice } from "@/features/demo/use-demo-notice";
import { routes } from "@/navigation/routes";
import { useTabBarSpace } from "@/navigation/tab-bar/tab-bar-metrics";
import { IconButton } from "@/ui/icon-button";
import { Screen } from "@/ui/screen";

/** Keeps the hint and the Save control of a rename row above the keyboard. */
const RENAME_ACTIONS_SPACE = 88;

function RunnerSettingsRow(): ReactElement {
  const router = useRouter();
  const list = useRunners();
  const { phase } = useCommandGate();
  const runners = phase.kind === "connected" && list.isSuccess ? list.data.runners : [];
  const availability = runnerAvailabilitySummary(runners);
  return (
    <SettingsRow
      title="Runners"
      // The dot of the icon says that every runner is online, so only a problem gets its count.
      description={
        availability && availability.indicator !== "online"
          ? availability.label
          : "Connect computers to this host."
      }
      leading={
        <SettingsIconTile>
          <RunnerIcon status={availability?.indicator} size={18} />
        </SettingsIconTile>
      }
      onPress={() => router.push(routes.runners())}
      accessibilityLabel={availability ? `Runners, ${availability.label}` : "Runners"}
      accessibilityHint="Connect computers to this host and manage their repositories."
    />
  );
}

function ModelsSettingsRow(): ReactElement {
  const router = useRouter();
  return (
    <SettingsRow
      title="Models"
      description="Choose the models and the defaults of every runner."
      leading={<SettingsIconTile icon="brain" />}
      onPress={() => router.push(routes.models())}
      accessibilityHint="Turns models on or off and sets the default models."
    />
  );
}

/** The diagnostics verdict, as the desktop diagnostics trigger. It shows while the host answers. */
function DiagnosticsSummary(): ReactElement | null {
  const { phase } = useCommandGate();
  const { model } = useDiagnosticsModel();
  if (phase.kind !== "connected") return null;
  const summary = model.summaryState;
  const presentation = diagnosticsSummaryPresentation(summary.tone);
  return (
    <StatusPill
      label={summary.label}
      variant={presentation.variant}
      busy={presentation.inProgress}
      accessibilityLabel={`Diagnostics: ${summary.label}`}
    />
  );
}

/**
 * The host tab: the saved hosts, as the desktop host connection dialog, with the current host
 * first, and the diagnostics of the host.
 */
export default function HostScreen(): ReactElement {
  const router = useRouter();
  const tabBarSpace = useTabBarSpace({ automaticInsets: true });
  const state = useHostSessionState();
  const session = useActiveSession();
  const { phase } = useCommandGate();
  const notice = useDemoNotice();
  const hosts = state.status === "active" ? state.hosts : [];
  const damagedHosts = state.status === "active" ? state.damagedHosts : [];
  const demo = session.kind === "demo";
  const addHost = useCallback(() => {
    if (demo) notice("Exit the demo to add a host.");
    else router.push(routes.addHost());
  }, [demo, notice, router]);
  const headerRight = useCallback(
    () => (
      // A plain control, so it does not compete with the create button of the tab bar.
      <IconButton icon="plus" color="label" accessibilityLabel="Add Host" onPress={addHost} />
    ),
    [addHost],
  );
  return (
    // Each host row shows its connection status, so the screen shows no banner.
    <Screen background="grouped" banner={false}>
      <Stack.Screen options={{ headerRight }} />
      <KeyboardAwareScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        bottomOffset={RENAME_ACTIONS_SPACE}
        contentContainerStyle={[styles.content, { paddingBottom: tabBarSpace }]}
      >
        {session.kind === "demo" ? (
          <DemoHostSection />
        ) : (
          <SavedHostsList
            hosts={hosts}
            damagedHosts={damagedHosts}
            activeHostId={session.host.id}
            activePhase={phase}
            activeHostSettings={[
              <ModelsSettingsRow key="models" />,
              <RunnerSettingsRow key="runners" />,
            ]}
            onAddHost={addHost}
          />
        )}
        {session.kind === "remote" ? <TryDemoSection hostLabel={session.host.label} /> : null}
        <SettingsSection title="Health" description="The checks of the connected host.">
          <DividedCard>
            <SettingsRow
              title="Diagnostics"
              description="Runtimes, host tools, and workspace checks"
              leading={<SettingsIconTile icon="shield-check" />}
              trailing={<DiagnosticsSummary />}
              onPress={() => router.push(routes.diagnostics())}
              accessibilityHint="Shows host, workspace, runtime, and tool health."
            />
          </DividedCard>
        </SettingsSection>
      </KeyboardAwareScrollView>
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
