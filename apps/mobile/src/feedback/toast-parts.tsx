import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Icon, type IconName } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { TOAST_STATUS_COLUMN } from "./toast-styles";

/** The tone of a toast state or a step state. It sets the color of its icon. */
export type ToastTone = "running" | "info" | "success" | "warning" | "error" | "muted";

/**
 * The icon of a toast state or a step state in the status column, as the desktop `TraceIcon`.
 * `loader-circle` turns, for running work.
 */
export function ToastStatusIcon({ icon, tone }: { icon: IconName; tone: ToastTone }): ReactElement {
  const color = toneStyles[tone];
  return (
    <View style={toneStyles.column}>
      {icon === "loader-circle" ? (
        <LoaderSpinner size={16} colorStyle={color} />
      ) : (
        <Icon name={icon} size={16} colorStyle={color} />
      )}
    </View>
  );
}

/**
 * The controls at the end of the title line of every toast: a chevron that opens or folds long
 * content, and a close button.
 */
export function ToastControls({
  expanded,
  onToggle,
  toggleLabels,
  onClose,
  closeLabel,
}: {
  expanded: boolean;
  /** Omit for content that fits, which has nothing to fold. */
  onToggle: (() => void) | undefined;
  toggleLabels: { expand: string; collapse: string };
  /** Omit when the toast cannot close, as the inline card of a pending start. */
  onClose: (() => void) | undefined;
  closeLabel: string;
}): ReactElement {
  return (
    <View style={styles.controls}>
      {onToggle ? (
        <IconButton
          icon={expanded ? "chevron-up" : "chevron-down"}
          size={16}
          color="tertiaryLabel"
          onPress={onToggle}
          accessibilityLabel={expanded ? toggleLabels.collapse : toggleLabels.expand}
          expanded={expanded}
        />
      ) : null}
      {onClose ? (
        <IconButton
          icon="x"
          size={16}
          color="tertiaryLabel"
          onPress={onClose}
          accessibilityLabel={closeLabel}
        />
      ) : null}
    </View>
  );
}

/** The icon colors of the desktop toasts and traces. */
const toneStyles = StyleSheet.create((theme) => ({
  column: {
    width: TOAST_STATUS_COLUMN,
    height: TOAST_STATUS_COLUMN,
    alignItems: "center",
    justifyContent: "center",
  },
  // A dark card takes the brighter blue, so running work reads as clearly as the other states.
  running: { color: theme.scheme === "light" ? theme.desktop.infoAccent : theme.desktop.infoMuted },
  info: { color: theme.scheme === "light" ? theme.desktop.infoAccent : theme.desktop.infoMuted },
  success: { color: theme.desktop.successIcon },
  warning: { color: theme.desktop.warningAccent },
  error: { color: theme.desktop.destructive },
  muted: { color: theme.colors.tertiaryLabel },
}));

const styles = StyleSheet.create((theme) => ({
  // The control icons center on the title line. A plain `IconButton` is 4 points smaller than the
  // touch target, and its touch area reaches into the card padding.
  controls: {
    flexDirection: "row",
    flexShrink: 0,
    // The close icon centers as far from the card edge as the status icon.
    marginVertical: -(theme.touchTarget - 4 - TOAST_STATUS_COLUMN) / 2,
    marginRight: -(theme.touchTarget - 4 - TOAST_STATUS_COLUMN) / 2,
  },
}));
