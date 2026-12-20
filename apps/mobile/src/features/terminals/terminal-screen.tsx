import { terminalTabLabel } from "@openducktor/frontend-core/terminals/terminal-presentation-state";
import { useDismissibleNotice } from "@openducktor/frontend-core/lib/use-dismissible-notice";
import { Stack, useLocalSearchParams, useNavigation } from "expo-router";
import { StackActions } from "expo-router/react-navigation";
import { type ReactElement, useCallback, useMemo } from "react";
import { ActivityIndicator, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { WorkHeaderTitle } from "@/features/work-owner/work-header-title";
import type { CheckedOutWorkOwner } from "@/features/work-owner/work-owner-context";
import { WorkOwnerScreen } from "@/features/work-owner/work-owner-screen";
import { toWorkOwnerParams } from "@/features/work-owner/work-owner-params";
import {
  buildTerminalRouteParams,
  type TerminalRouteContext,
  useTerminalRouteContext,
} from "@/navigation/terminal-route-params";
import { useAppTheme } from "@/theme/app-theme-context";
import { IconButton } from "@/ui/icon-button";
import { EmptyState } from "@/ui/states";
import { findTerminalTab } from "./terminal-list-model";
import { TerminalNoticeStrip, TerminalTransportNotice } from "./terminal-notice-strip";
import { TerminalPane } from "./terminal-pane";
import { TerminalRestartButton } from "./terminal-restart-button";
import { useOwnerTerminals } from "./use-owner-terminals";
import { useTerminalClose } from "./use-terminal-close";

/** One terminal of a task or chat, attached and ready for input. */
export function TerminalScreen(): ReactElement {
  const params = useLocalSearchParams();
  const { tabId } = params;
  const id = Array.isArray(tabId) ? tabId[0] : tabId;
  const routeContext = useTerminalRouteContext(params);
  return (
    <WorkOwnerScreen title="Terminal" diffs={false} needsCheckout>
      {(owner) =>
        id ? (
          <TerminalContent owner={owner} routeContext={routeContext} tabId={id} />
        ) : (
          <EmptyState
            icon="link-off"
            title="Incomplete Link"
            message="It does not name a terminal. Open the terminal again from Terminals."
          />
        )
      }
    </WorkOwnerScreen>
  );
}

function TerminalContent({
  owner,
  routeContext,
  tabId,
}: {
  owner: CheckedOutWorkOwner;
  routeContext: TerminalRouteContext;
  tabId: string;
}): ReactElement {
  const navigation = useNavigation();
  const theme = useAppTheme();
  const model = useOwnerTerminals(owner);
  const goBack = useCallback(() => {
    navigation.dispatchSync(
      StackActions.popTo(
        "work/terminals",
        buildTerminalRouteParams(toWorkOwnerParams(owner.ref), routeContext),
      ),
    );
  }, [navigation, owner.ref, routeContext]);
  const { close, closeUnknown } = useTerminalClose(model, { onClosing: goBack });
  const tab = findTerminalTab(model.tabs, tabId);
  const closing = tab !== null && model.closingTabIds.has(tab.tabId);
  // The close control of the desktop terminal tab. It turns into a spinner while the host closes.
  const { controller, runnerId } = model;
  const headerRight = useCallback(() => {
    if (tab?.requestState !== "ready") return null;
    const label = terminalTabLabel(tab);
    const closeControl = closing ? (
      <View
        style={styles.closing}
        accessibilityRole="progressbar"
        accessibilityLabel={`Closing ${label}`}
      >
        <ActivityIndicator size="small" color={theme.desktop.mutedForeground} />
      </View>
    ) : (
      <IconButton
        icon="x"
        command
        accessibilityLabel={`Close ${label}`}
        onPress={() => void close(tab)}
      />
    );
    return (
      <View style={styles.actions}>
        {controller && runnerId && !closing ? (
          <TerminalRestartButton
            runnerId={runnerId}
            summary={tab.summary}
            controller={controller}
          />
        ) : null}
        {closeControl}
      </View>
    );
  }, [close, closing, controller, runnerId, tab, theme.desktop.mutedForeground]);
  const options = useMemo(() => {
    const label = tab ? terminalTabLabel(tab) : "Terminal";
    // A terminal label is often its working directory: the title shows the folder name.
    const name = label.split("/").findLast((part) => part.length > 0) ?? label;
    return {
      title: label,
      headerTitle: () => <WorkHeaderTitle title={name} subtitle={name === label ? null : label} />,
      headerRight,
    };
  }, [headerRight, tab]);
  const closeNotice = useDismissibleNotice(tab ? (closeUnknown.get(tab.tabId) ?? null) : null);
  return (
    <>
      <Stack.Screen options={options} />
      <TerminalTransportNotice model={model} />
      {closeNotice.visible !== null ? (
        <TerminalNoticeStrip
          tone="warning"
          edge="top"
          title="Result not confirmed"
          message={`The close result was lost. ${closeNotice.visible}`}
          onDismiss={closeNotice.dismiss}
        />
      ) : null}
      <TerminalPane
        owner={owner}
        routeContext={routeContext}
        model={model}
        tabId={tabId}
        onRemoveLost={(lost) => void close(lost)}
        onBack={goBack}
      />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: "row", alignItems: "center" },
  closing: {
    minWidth: theme.touchTarget - 4,
    minHeight: theme.touchTarget - 4,
    alignItems: "center",
    justifyContent: "center",
  },
}));
