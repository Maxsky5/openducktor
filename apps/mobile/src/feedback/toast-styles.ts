import { StyleSheet } from "react-native-unistyles";

/**
 * The width of the status column, as the desktop `TraceIcon`: a 16-point icon in a 20-point slot.
 * The title line, the step icons, and the guide line of the steps align on it.
 */
export const TOAST_STATUS_COLUMN = 20;

export const toastStyles = StyleSheet.create((theme) => ({
  // `border bg-card shadow-xl`, as the desktop toast.
  card: {
    overflow: "hidden",
    borderRadius: theme.radius.xl,
    borderCurve: "continuous",
    borderWidth: 1,
    // A dark theme shows no shadow, so the card takes the stronger input border to stand off the
    // cards under it.
    borderColor: theme.scheme === "light" ? theme.desktop.border : theme.desktop.input,
    backgroundColor: theme.desktop.raised,
    boxShadow: theme.shadows.overlay,
  },
  // The status icon, the title, and the controls share the first line.
  header: { flexDirection: "row", alignItems: "flex-start", gap: theme.space.sm },
  heading: { flex: 1, minWidth: 0 },
  // A scroll view clips the shadows of its cards. While its cards fit, a toast stack draws outside
  // its bounds. Its host spans the window, and the stack pads its cards at the sides, so a stack
  // that scrolls keeps the side shadows. Use `stack` on the scroll view and `stackContent` on its
  // content.
  stack: { width: "100%", maxWidth: 520 + 2 * theme.space.md, flexGrow: 0 },
  stackContent: { gap: theme.space.sm, paddingHorizontal: theme.space.md },
  stackFits: { overflow: "visible" },
  // Text lines start under the title, after the status column, as `pl-7` on desktop.
  textColumn: { paddingLeft: TOAST_STATUS_COLUMN + theme.space.sm },
  // A control at the end of a line. Its icon centers as far from the card edge as the status icon,
  // and its touch area reaches into the card padding.
  endControl: {
    width: theme.touchTarget - 4,
    alignItems: "center",
    marginRight: -(theme.touchTarget - 4 - TOAST_STATUS_COLUMN) / 2,
  },
  // The reason lines of a failure and a warning, as the desktop toast text.
  errorText: { color: theme.desktop.destructive },
  // A dark card shows the warning in the color of its icon, as an error. That color is too light for
  // text on a light card, which takes the muted warning text color.
  warningText: {
    color: theme.scheme === "light" ? theme.desktop.warningMuted : theme.desktop.warningAccent,
  },
  // A filled button of a toast is flat, as the desktop toast action. The card has its own shadow.
  flatAction: { boxShadow: "none" },
  // The buttons of a toast: one row under the text, as small buttons.
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.space.sm,
    // The extra space around the row balances the hard edges of the buttons with the card padding.
    paddingVertical: theme.space.xs,
    paddingLeft: TOAST_STATUS_COLUMN + theme.space.sm,
  },
}));
