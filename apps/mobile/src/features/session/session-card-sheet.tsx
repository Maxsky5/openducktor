import { useSessionChipRuntime } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  type SessionDirectoryEntry,
  type SessionKey,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { worktreeBranchQueryOptions } from "@openducktor/frontend-core/queries/git";
import { formatElapsedAgo, useMinuteClock } from "@openducktor/frontend-core/lib/relative-time";
import { useSessionDirectoryEntry } from "@openducktor/frontend-core/queries/session-directory";
import { workspaceListQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useSessionAgent } from "@openducktor/frontend-core/sessions/session-agent";
import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { WorkspaceTile } from "@/features/workspaces/workspace-tile";
import { SheetFrame } from "@/navigation/sheet-frame";
import { monoWeight, sansWeight } from "@/theme/tokens";
import { RuntimeIcon } from "@/ui/brand-icons";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { SessionFact } from "./session-fact";

/**
 * The desktop `SessionHoverCardBody`: the workspace of a session, its runtime with its model and
 * effort, the branch of its folder when it has a repository, and its last activity.
 */
function SessionCardFacts({
  entry,
  workspace,
  branch,
}: {
  entry: SessionDirectoryEntry;
  workspace: WorkspaceRecord | null;
  branch: string | null;
}): ReactElement {
  const agent = useSessionAgent(entry.address);
  const runtimeLabel =
    useSessionChipRuntime(entry)?.label ?? RUNTIME_DESCRIPTORS_BY_KIND[entry.runtimeKind].label;
  const now = useMinuteClock();
  const lastActivity = Date.parse(entry.lastActivityAt);
  return (
    <View style={styles.facts}>
      {workspace ? (
        <SessionFact label="Workspace" icon={<WorkspaceTile workspace={workspace} size="xs" />}>
          <Text numberOfLines={1} style={styles.text}>
            {workspace.workspaceName}
          </Text>
        </SessionFact>
      ) : null}
      <SessionFact
        label="Model"
        icon={
          <View accessible accessibilityLabel={runtimeLabel}>
            <RuntimeIcon runtimeKind={entry.runtimeKind} size={16} />
          </View>
        }
      >
        <Text numberOfLines={1} style={styles.text}>
          {agent?.modelName ?? runtimeLabel}
        </Text>
        {entry.model?.variant ? (
          <View style={styles.effort}>
            <Text style={styles.effortText}>{entry.model.variant}</Text>
          </View>
        ) : null}
      </SessionFact>
      {branch ? (
        <SessionFact
          label="Branch"
          icon={<Icon name="git-branch" size={16} colorStyle={styles.muted} />}
        >
          <Text numberOfLines={1} style={styles.branch}>
            {branch}
          </Text>
        </SessionFact>
      ) : null}
      {Number.isNaN(lastActivity) ? null : (
        <Text style={styles.activity}>Active {formatElapsedAgo(now - lastActivity)}</Text>
      )}
    </View>
  );
}

/**
 * The card of a session that a long press on its chip opens, as the desktop chip opens it on
 * hover: its title and task, then its facts. A session that is not available says so.
 */
export function SessionCardSheet({ session }: { session: SessionKey | null }): ReactElement {
  const lookup = useSessionDirectoryEntry(session);
  const entry = lookup.status === "available" ? lookup.entry : null;
  const workspaces = useQuery(workspaceListQueryOptions());
  const workspace =
    workspaces.data?.find(({ workspaceId }) => workspaceId === session?.workspaceId) ?? null;
  const readsBranch = workspace !== null && hasRepository(workspace);
  const branch = useQuery({
    ...worktreeBranchQueryOptions(
      entry ? { runnerId: entry.runnerId, workspaceId: entry.address.workspaceId } : null,
      entry?.workingDirectory ?? null,
    ),
    enabled: entry !== null && readsBranch,
  });
  if (entry) {
    // Every fact shows at once: the sheet waits for the branch of the session folder.
    if (readsBranch && branch.isPending) return <SheetFrame title="Session" loading />;
    return (
      <SheetFrame title={entry.displayName} subtitle={entry.taskId ?? "Chat"}>
        <SessionCardFacts entry={entry} workspace={workspace} branch={branch.data?.name ?? null} />
      </SheetFrame>
    );
  }
  if (lookup.status === "loading") return <SheetFrame title="Session" loading />;
  return (
    <SheetFrame title="Session not available">
      <Text variant="callout" tone="secondary">
        {lookup.status === "error" ? lookup.error : "This session no longer exists."}
      </Text>
    </SheetFrame>
  );
}

const styles = StyleSheet.create((theme) => ({
  facts: { gap: theme.space.md },
  text: {
    ...sansWeight("medium"),
    flexShrink: 1,
    fontSize: 14,
    lineHeight: 20,
    color: theme.desktop.foreground,
  },
  branch: {
    ...monoWeight("regular"),
    flexShrink: 1,
    fontSize: 14,
    lineHeight: 20,
    color: theme.desktop.foreground,
  },
  muted: { color: theme.desktop.mutedForeground },
  // The desktop effort pill of the model picker: `rounded-md border border-border bg-secondary
  // px-1.5 py-0.5 text-[11px] font-medium text-secondary-foreground`.
  effort: {
    borderWidth: 1,
    borderColor: theme.desktop.border,
    borderRadius: theme.radius.xs,
    backgroundColor: theme.desktop.secondary,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  effortText: {
    ...sansWeight("medium"),
    fontSize: 12,
    lineHeight: 14,
    color: theme.desktop.secondaryForeground,
  },
  activity: {
    ...sansWeight("regular"),
    fontSize: 13,
    lineHeight: 18,
    color: theme.desktop.mutedForeground,
  },
}));
