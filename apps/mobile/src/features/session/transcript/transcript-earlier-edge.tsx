import type { SessionHistoryPaginationState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { useRecyclingState } from "@shopify/flash-list";
import { type ReactElement, use } from "react";
import { StyleSheet as NativeStyleSheet, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { sansWeight } from "@/theme/tokens";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { TranscriptNotice, TranscriptStartupTrace } from "./transcript-notice";
import {
  TranscriptNoticeContext,
  TranscriptPaginationContext,
  TranscriptShownContext,
  TranscriptStartupContext,
} from "./transcript-notice-context";

const topEdgeStyles = NativeStyleSheet.create({
  topSpace: { height: 16 },
});
const TOP_SPACE = <View style={topEdgeStyles.topSpace} />;

/** Top edge cell of a transcript list: earlier-page control, startup trace, and session notice. */
export function TranscriptTopEdge(): ReactElement {
  const shown = use(TranscriptShownContext);
  const startupAttemptId = use(TranscriptStartupContext);
  const notice = use(TranscriptNoticeContext);
  const paginationControl = use(TranscriptPaginationContext);
  const showStartup = shown && startupAttemptId !== null;
  const showPagination = shown && paginationControl !== null;
  const paginationKey = showPagination
    ? `${paginationControl.pagination.hasEarlier}:${paginationControl.pagination.loadingEarlier}:${paginationControl.pagination.earlierError ?? ""}`
    : "";
  // Notify FlashList to re-measure the top edge cell in the same frame when pagination status changes.
  useRecyclingState(paginationKey, [paginationKey]);
  if (!showStartup && !notice && !showPagination) return TOP_SPACE;
  return (
    <View>
      {showPagination ? (
        <TranscriptEarlierEdge
          pagination={paginationControl.pagination}
          onLoadEarlier={paginationControl.onLoadEarlier}
        />
      ) : null}
      {showStartup ? <TranscriptStartupTrace attemptId={startupAttemptId} /> : null}
      {notice ? <TranscriptNotice notice={notice} /> : null}
    </View>
  );
}

/**
 * Top-of-transcript control shown when the host served a bounded page of session history.
 * Displays progress while an earlier page loads, an inline retry banner on error, or a button
 * to fetch the next earlier page.
 */
export function TranscriptEarlierEdge({
  pagination,
  onLoadEarlier,
}: {
  pagination: SessionHistoryPaginationState;
  onLoadEarlier: (() => void) | null;
}): ReactElement | null {
  const { desktop } = useAppTheme();

  if (pagination.loadingEarlier) {
    return (
      <View
        style={styles.container}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel="Loading earlier messages"
        accessibilityState={{ busy: true }}
      >
        <View style={styles.loadingRow}>
          <LoaderSpinner size={12} color={desktop.mutedForeground} />
          <Text style={styles.loadingText}>Loading earlier messages…</Text>
        </View>
      </View>
    );
  }

  if (pagination.earlierError !== null) {
    return (
      <View style={styles.container}>
        <View style={styles.errorBanner} accessibilityRole="alert">
          <Text numberOfLines={3} style={styles.errorText}>
            {pagination.earlierError}
          </Text>
          {onLoadEarlier ? (
            <Touchable
              feedback="opacity"
              onPress={onLoadEarlier}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Retry loading earlier messages"
              style={styles.retryButton}
            >
              <Text style={styles.retryText}>Retry</Text>
            </Touchable>
          ) : null}
        </View>
      </View>
    );
  }

  if (!pagination.hasEarlier || onLoadEarlier === null) {
    return null;
  }

  return (
    <View style={styles.container}>
      <Touchable
        feedback="scale"
        onPress={onLoadEarlier}
        accessibilityRole="button"
        accessibilityLabel="Load earlier messages"
        style={styles.button}
      >
        <Text style={styles.buttonText}>Load earlier messages</Text>
      </Touchable>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    alignItems: "center",
    paddingHorizontal: theme.layout.screenPadding,
    paddingTop: theme.space.md,
    paddingBottom: theme.space.sm,
  },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    paddingVertical: theme.space.xs,
  },
  loadingText: {
    ...sansWeight("regular"),
    fontSize: 12.5,
    lineHeight: 18,
    color: theme.desktop.mutedForeground,
  },
  button: {
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.xs + 2,
    borderRadius: theme.radius.pill,
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.raised,
  },
  buttonText: {
    ...sansWeight("medium"),
    fontSize: 12.5,
    lineHeight: 18,
    color: theme.desktop.foreground,
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    width: "100%",
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.destructiveBorder,
    backgroundColor: theme.desktop.destructiveSurface,
  },
  errorText: {
    ...sansWeight("regular"),
    fontSize: 12.5,
    lineHeight: 18,
    flex: 1,
    color: theme.desktop.destructiveSurfaceForeground,
  },
  retryButton: {
    paddingHorizontal: theme.space.xs,
    paddingVertical: 2,
  },
  retryText: {
    ...sansWeight("semibold"),
    fontSize: 12.5,
    lineHeight: 18,
    color: theme.desktop.destructiveSurfaceForeground,
  },
}));
