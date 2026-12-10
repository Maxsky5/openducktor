import type { AgentAssetMcpConnectionState, SessionMcpServerOption } from "@openducktor/contracts";
import { StyleSheet } from "react-native-unistyles";
import type { Tone } from "@/theme/tokens";

export const MCP_CONNECTION_STATE_TONE = {
  connected: "success",
  connecting: "info",
  disabled: "neutral",
  failed: "destructive",
  needs_sign_in: "warning",
  not_started: "neutral",
} as const satisfies Record<AgentAssetMcpConnectionState, Tone>;

export const resolveMobileMcpLockText = (option: SessionMcpServerOption): string | null => {
  if (option.lockedReason === null) return null;
  return option.settingsAction === "agent_assets"
    ? `${option.lockedReason} Change this server in Agent assets on desktop or web.`
    : option.lockedReason;
};

export const sessionMcpStyles = StyleSheet.create((theme) => ({
  sheetBody: { gap: theme.space.md },
  list: { gap: theme.space.sm },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.md,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.colors.surface,
  },
  rowMain: { flex: 1, minWidth: 0, gap: theme.space.xs },
  rowHeader: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: theme.space.xs },
  rowName: { flexShrink: 1 },
  footerNote: { textAlign: "center" },
  composerTrigger: {
    width: 28,
    height: 28,
    borderRadius: theme.radius.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  noticeDot: {
    position: "absolute",
    top: 4,
    right: 4,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.amber,
  },
  recoveryCard: { paddingTop: theme.space.xs },
}));
