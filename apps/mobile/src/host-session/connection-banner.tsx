import { type ReactElement, useCallback } from "react";
import { View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { type CalloutTone, calloutColors } from "@/ui/callout-colors";
import { Button } from "@/ui/button";
import { haptics } from "@/ui/haptics";
import { Icon, type IconName } from "@/ui/icon";
import { Text } from "@/ui/text";
import { usePendingAction } from "@/ui/use-pending-action";
import { useShownAfter } from "@/ui/use-shown-after";
import { useActiveSession, useCommandGate, useNewerHostNotice } from "./active-session-context";
import { retryConnection } from "./retry-connection";
import { type ConnectionPhase, connectionCopy } from "./connection-phase";

const ENTER = FadeIn.duration(200);
const EXIT = FadeOut.duration(160);

/** A state that the app works on by itself, such as a reconnect after unlock, shows after this. */
const BUSY_DELAY_MS = 800;

/**
 * One status line above a screen that shows its last content while the host is not connected,
 * in the colors of a desktop notice. Host command controls stay disabled through the command
 * gate. A screen with nothing to show uses `HostConnectionState` instead, so the status shows once.
 * While connected, it shows the notice of a newer host until the user hides it.
 */
export function ConnectionBanner(): ReactElement | null {
  const { phase } = useCommandGate();
  const hideNewerHost = useNewerHostNotice();
  const session = useActiveSession();
  const { host } = session;
  const retry = useCallback(() => retryConnection(session), [session]);
  const attempt = usePendingAction(retry, haptics.error);
  const copy = phase.kind === "connected" ? null : connectionCopy(phase, host.label);
  const shown = useShownAfter(copy !== null, copy?.busy ? BUSY_DELAY_MS : 0);
  if (!copy) return hideNewerHost ? <NewerHostBanner hide={hideNewerHost} /> : null;
  if (!shown) return null;
  const busy = copy.busy || attempt.pending;
  return (
    <BannerFrame
      tone={copy.tone}
      icon={bannerIcon(busy, phase)}
      status={attempt.pending ? "Retrying…" : copy.status}
      detail={busy ? host.label : "Showing saved content. Actions are paused."}
      accessibilityLabel={copy.message ? `${copy.status}. ${copy.message}` : copy.status}
      action={
        copy.canRetry ? (
          <Button
            label="Retry"
            variant="outline"
            size="sm"
            disabled={attempt.pending}
            onPress={attempt.run}
            accessibilityLabel="Retry the connection now"
          />
        ) : null
      }
    />
  );
}

/** A spinner while the app works on the connection, else the icon of the lost network or host. */
const bannerIcon = (busy: boolean, phase: ConnectionPhase): IconName | "busy" => {
  if (busy) return "busy";
  return phase.kind === "offline" ? "wifi-off" : "cloud-off";
};

const NEWER_HOST_STATUS = "This host is newer than this app";
const NEWER_HOST_DETAIL = "Some items are hidden. Update OpenDucktor on this device to see them.";

/** The host sent data that this app skipped, such as a new kind of task or approval. */
function NewerHostBanner({ hide }: { hide: () => void }): ReactElement {
  return (
    <BannerFrame
      tone="info"
      icon="info"
      status={NEWER_HOST_STATUS}
      detail={NEWER_HOST_DETAIL}
      accessibilityLabel={`${NEWER_HOST_STATUS}. ${NEWER_HOST_DETAIL}`}
      action={
        <Button
          label="Hide"
          variant="outline"
          size="sm"
          onPress={hide}
          accessibilityLabel="Hide the notice about a newer host"
        />
      }
    />
  );
}

/** One banner line: an icon or a spinner, a status, a detail, and an optional action. */
function BannerFrame({
  tone,
  icon,
  status,
  detail,
  accessibilityLabel,
  action,
}: {
  tone: CalloutTone;
  icon: IconName | "busy";
  status: string;
  detail: string;
  accessibilityLabel: string;
  action: ReactElement | null;
}): ReactElement {
  const colors = calloutColors(useAppTheme(), tone);
  return (
    <Animated.View
      entering={ENTER}
      exiting={EXIT}
      style={[styles.banner, { backgroundColor: colors.surface, borderColor: colors.border }]}
      accessibilityRole="alert"
      accessibilityLabel={accessibilityLabel}
    >
      {icon === "busy" ? (
        <LoaderSpinner size={16} color={colors.muted} />
      ) : (
        <Icon name={icon} size={16} colorValue={colors.muted} />
      )}
      <View style={styles.text}>
        <Text variant="subhead" weight="medium" numberOfLines={1} style={{ color: colors.text }}>
          {status}
        </Text>
        <Text variant="footnote" numberOfLines={2} style={{ color: colors.muted }}>
          {detail}
        </Text>
      </View>
      {action}
    </Animated.View>
  );
}

const styles = StyleSheet.create((theme) => ({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.md,
    marginHorizontal: theme.layout.screenPadding,
    marginTop: theme.space.xs,
    marginBottom: theme.space.sm,
    paddingLeft: theme.space.md,
    paddingRight: 10,
    paddingVertical: 10,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    borderWidth: 1,
  },
  text: { flex: 1, minWidth: 0, gap: 1 },
}));
