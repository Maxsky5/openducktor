import type { ReactElement } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { SessionWorkflowRail } from "../header/session-workflow-rail";
import { useSessionTarget } from "../session-target";
import { SessionTodosPanel, useVisibleSessionTodos } from "./session-todos-panel";

/** The side panel of a low window, such as a phone in landscape, leaves the transcript most width. */
const COMPACT_WIDTH = 232;
const WIDE_WIDTH = 320;

/**
 * The side panel of a low or wide window: the workflow rail of a task session as a column, then
 * the Session Todos. The transcript keeps the height that the rail takes under the navigation
 * bar in portrait. Both parts scroll together, so a long part leaves no other part cut off. The
 * panel shows only with content, so a chat without todos keeps the whole
 * width for its transcript.
 */
export function SessionSidePanel({ compact }: { compact: boolean }): ReactElement | null {
  const { owner, readOnly, workspace } = useSessionTarget();
  const todos = useVisibleSessionTodos();
  const { bottom } = useSafeAreaInsets();
  const rail = owner.kind === "task" && !readOnly ? owner : null;
  if (!rail && todos.length === 0) return null;
  return (
    <>
      <View style={styles.divider} />
      <ScrollView
        style={[styles.panel, { width: compact ? COMPACT_WIDTH : WIDE_WIDTH }]}
        accessibilityRole="summary"
      >
        {rail ? (
          <SessionWorkflowRail
            workspaceId={workspace.workspaceId}
            role={rail.role}
            orientation="column"
          />
        ) : null}
        <SessionTodosPanel variant="side" />
        <View style={{ height: bottom }} />
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  divider: { width: theme.hairline, backgroundColor: theme.colors.separator },
  panel: { flexGrow: 0, flexShrink: 0, backgroundColor: theme.colors.groupedBackground },
}));
