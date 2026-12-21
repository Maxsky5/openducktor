import {
  listSessionSubagents,
  type SessionSubagent,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import { useSubagentRowDuration } from "@openducktor/frontend-core/sessions/session-view/use-subagent-duration";
import {
  type SubagentTree,
  type SubagentTreeRoot,
  type SubagentTreeRow,
  useSubagentTree,
} from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import type {
  AgentChatMessage,
  AgentSessionState,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import {
  useAgentOperationsContext,
  useHostRuntimeProfiles,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { subagentClock } from "../subagent-clock";
import { SubagentIcon } from "../subagent-run";
import { useChildNavigation, type SubagentViewTarget } from "../child-navigation";
import { memo, type ReactElement, useCallback, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/ui/button";
import { FlashList } from "@/ui/flash-list";
import { Icon } from "@/ui/icon";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { EmptyState, ErrorState } from "@/ui/states";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useSessionTarget } from "../session-target";
import { useSessionChat, useSessionTranscript } from "../use-session-transcript";
import { useSessionSelector } from "../use-session-selector";
import {
  subagentIndentLevel,
  subagentRootStatus,
  subagentRowLabel,
  subagentsSummaryLabel,
  subagentTreeRow,
} from "./subagent-rows";

const NO_SUBAGENTS: readonly SessionSubagent[] = Object.freeze([]);
// One list for each messages array, so a store update without new messages costs nothing.
const subagentsByMessages = new WeakMap<readonly AgentChatMessage[], readonly SessionSubagent[]>();

const listedSubagents = (messages: readonly AgentChatMessage[]): readonly SessionSubagent[] => {
  let subagents = subagentsByMessages.get(messages);
  if (!subagents) {
    const listed = listSessionSubagents(messages);
    subagents = listed.length > 0 ? listed : NO_SUBAGENTS;
    subagentsByMessages.set(messages, subagents);
  }
  return subagents;
};

// A session changes for the tree only when one of its Subagent messages changes, so streaming
// text keeps the header and the sheet still.
const sameSubagentMessages = (a: AgentSessionState | null, b: AgentSessionState | null) => {
  if (a === b) return true;
  if (a === null || b === null) return false;
  const left = listedSubagents(a.messages.items);
  const right = listedSubagents(b.messages.items);
  return (
    left.length === right.length &&
    left.every((subagent, index) => subagent.meta === right[index]?.meta)
  );
};

const selectSession = (session: AgentSessionState | null) => session;
const selectHistoryLoad = (session: AgentSessionState | null) => ({
  state: session?.historyLoadState,
  failure: session?.historyLoadFailure?.summary,
});

/** The Subagents of the session of the screen and their Subagents, as on desktop. */
export type SessionSubagents = {
  /** The direct Subagents of the session. It costs no read, so the menu shows it at once. */
  directCount: number;
  /** The tree. It loads only while `loadTree` is true, and its query cache keeps the levels. */
  tree: SubagentTree;
};

/**
 * The Subagents of the session of the screen. Pass `enabled: false` where the screen shows no
 * Subagents, and `loadTree: true` only while the menu or the sheet shows, so opening a session
 * starts no read of its Subagents.
 */
export const useSessionSubagents = (enabled: boolean, loadTree: boolean): SessionSubagents => {
  const { identity, sessionScope, runtimeProfileId, workspace } = useSessionTarget();
  const selected = useSessionSelector(
    enabled ? identity : null,
    selectSession,
    sameSubagentMessages,
  );
  const history = useSessionSelector(identity, selectHistoryLoad);
  const transcript = useSessionTranscript(selected);
  const { chat, links } = useSessionChat();
  const { loadAgentSessionHistory } = useAgentOperationsContext();
  const directCount = transcript ? listedSubagents(transcript.messages.items).length : 0;
  const { workspaceId } = workspace;
  const parent = useMemo(
    () => ({ ...identity, runtimeProfileId, sessionScope }),
    [identity, runtimeProfileId, sessionScope],
  );
  const root = useMemo<SubagentTreeRoot | null>(
    () =>
      enabled && loadTree
        ? {
            workspaceId,
            parent,
            chat,
            links,
            status: subagentRootStatus(
              history.state,
              history.failure,
              () => void loadAgentSessionHistory(identity),
            ),
          }
        : null,
    [
      chat,
      enabled,
      history.failure,
      history.state,
      identity,
      links,
      loadAgentSessionHistory,
      loadTree,
      parent,
      workspaceId,
    ],
  );
  return { directCount, tree: useSubagentTree(root) };
};

const rowKey = (row: SubagentTreeRow): string => row.key;
const rowType = (row: SubagentTreeRow): SubagentTreeRow["kind"] => row.kind;

/** The session menu opens this sheet. Delegated sessions open with their own composer. */
export function SessionSubagentsSheet({
  tree,
  visible,
  onClose,
}: {
  tree: SubagentTree;
  visible: boolean;
  onClose: () => void;
}): ReactElement {
  const { openSubagent } = useChildNavigation();
  const open = useCallback(
    (session: SubagentViewTarget) => {
      onClose();
      openSubagent(session);
    },
    [onClose, openSubagent],
  );
  const { rows, status } = tree;
  const last = rows.length - 1;
  const renderItem = useCallback(
    ({ item, index }: { item: SubagentTreeRow; index: number }) => (
      <View
        style={[styles.cell, index === 0 && styles.firstCell, index === last && styles.lastCell]}
      >
        {item.kind === "subagent" ? (
          <SubagentRowView item={item} first={index === 0} onOpen={open} />
        ) : (
          <ChildrenFailedRow
            depth={item.depth}
            first={index === 0}
            reason={item.reason}
            retry={item.retry}
          />
        )}
      </View>
    ),
    [last, open],
  );
  let content: ReactElement | null = null;
  if (status.kind === "failed") {
    content = (
      <ErrorState
        title="Could not load the subagents"
        message={status.reason}
        retryLabel="Retry"
        onRetry={status.retry}
      />
    );
  } else if (status.kind === "ready") {
    content = (
      <View style={styles.root}>
        {tree.notice ? (
          <Text variant="footnote" tone="secondary" style={styles.notice}>
            {tree.notice}
          </Text>
        ) : null}
        <View style={styles.root} accessibilityLabel={subagentsSummaryLabel(tree.counts)}>
          <FlashList
            data={rows}
            keyExtractor={rowKey}
            getItemType={rowType}
            renderItem={renderItem}
            extraData={renderItem}
            contentContainerStyle={styles.listContent}
            ListEmptyComponent={<EmptyState icon="cpu" title="No subagents yet" />}
          />
        </View>
      </View>
    );
  }
  return (
    <InPlaceSheet
      visible={visible}
      title="Subagents"
      onClose={onClose}
      scrolls={false}
      padded={false}
      loading={status.kind === "loading"}
      loadingLabel="Loading subagents…"
    >
      {content}
    </InPlaceSheet>
  );
}

/** Deeper levels keep the indent of level 3, as on desktop. */
const indentStyle = (depth: number) => {
  const level = subagentIndentLevel(depth);
  if (level === 0) return null;
  if (level === 1) return styles.indent1;
  return level === 2 ? styles.indent2 : styles.indent3;
};

const SubagentRowView = memo(function SubagentRowView({
  item,
  first,
  onOpen,
}: {
  item: Extract<SubagentTreeRow, { kind: "subagent" }>;
  first: boolean;
  onOpen: (session: SubagentViewTarget) => void;
}): ReactElement {
  const row = subagentTreeRow(item);
  const { session, title } = row;
  const profiles = useHostRuntimeProfiles();
  const profile = resolveSessionProfileBadge({
    runtimeKind: row.runtime.runtimeKind,
    runtimeProfileId: row.runtime.runtimeProfileId,
    profiles,
  });
  const durationLabel = useSubagentRowDuration(
    row.active ? row.startedAtMs : undefined,
    row.durationMs,
    subagentClock,
  );
  const pending = row.pendingInputCount ? `${row.pendingInputCount} pending` : null;
  const subtitle = [
    row.statusLabel,
    row.mode,
    profile.kind === "none" ? null : profile.text,
    pending,
  ]
    .filter(Boolean)
    .join(" · ");
  const label = subagentRowLabel(row, profile.ariaLabel, durationLabel);
  const content = (
    <>
      {first ? null : <View style={styles.separator} />}
      <SubagentIcon runtimeKind={row.runtime.runtimeKind} tone={row.tone} />
      <View style={styles.rowText}>
        <Text variant="subhead" weight="medium" numberOfLines={2}>
          {title}
        </Text>
        <Text variant="caption1" tone="secondary">
          {subtitle}
        </Text>
        {row.summary && (
          <Text variant="footnote" tone="secondary" numberOfLines={2}>
            {row.summary}
          </Text>
        )}
        {row.error && (
          <Text variant="footnote" tone="red" selectable>
            {row.error}
          </Text>
        )}
      </View>
      {durationLabel && (
        <Text variant="footnote" tone="secondary" tabular>
          {durationLabel}
        </Text>
      )}
      {session && <Icon name="chevron-right" size={16} color="secondaryLabel" />}
    </>
  );
  if (!session) {
    return (
      <View style={[styles.row, indentStyle(row.depth)]} accessible accessibilityLabel={label}>
        {content}
      </View>
    );
  }
  return (
    <Touchable
      feedback="highlight"
      onPress={() => onOpen({ ...session, title })}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={
        session.subagentId
          ? "Opens the subagent session."
          : "Opens the Subagent session, read only."
      }
      style={[styles.row, indentStyle(row.depth)]}
    >
      {content}
    </Touchable>
  );
});

/** The subagents of a session did not load. The row gives the reason and a retry. */
function ChildrenFailedRow({
  depth,
  first,
  reason,
  retry,
}: {
  depth: number;
  first: boolean;
  reason: string;
  retry: () => void;
}): ReactElement {
  return (
    <View style={[styles.row, indentStyle(depth)]} accessibilityLiveRegion="polite">
      {first ? null : <View style={styles.separator} />}
      <Text variant="footnote" tone="red" style={styles.rowText} selectable>
        {`Could not load subagents. ${reason}`}
      </Text>
      <Button label="Retry" variant="gray" size="sm" icon="refresh" onPress={retry} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1 },
  notice: {
    paddingHorizontal: theme.layout.screenPadding,
    paddingBottom: theme.space.sm,
  },
  listContent: {
    paddingHorizontal: theme.layout.screenPadding,
    paddingTop: theme.space.sm,
    paddingBottom: theme.space.xxxl,
  },
  // Each cell draws its part of one card: the sides, and the top or the bottom at the ends.
  cell: {
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: theme.desktop.input,
    backgroundColor: theme.desktop.raised,
  },
  firstCell: {
    // Only the rounded cells clip. A clip on each cell makes the scroll drop frames on Android.
    overflow: "hidden",
    borderTopWidth: 1,
    borderTopLeftRadius: theme.radius.xl,
    borderTopRightRadius: theme.radius.xl,
    borderCurve: "continuous",
  },
  lastCell: {
    overflow: "hidden",
    borderBottomWidth: 1,
    borderBottomLeftRadius: theme.radius.xl,
    borderBottomRightRadius: theme.radius.xl,
    borderCurve: "continuous",
  },
  row: {
    minHeight: theme.touchTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.md,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
  },
  indent1: { marginLeft: theme.space.lg },
  indent2: { marginLeft: theme.space.lg * 2 },
  indent3: { marginLeft: theme.space.lg * 3 },
  separator: {
    position: "absolute",
    top: 0,
    right: 0,
    left: theme.space.md,
    height: theme.hairline,
    backgroundColor: theme.desktop.border,
  },
  rowText: { flex: 1, minWidth: 0, gap: theme.space.xxs },
}));
