import { runnerCaption } from "@openducktor/frontend-core/connection/runner-selection";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import {
  linkableRunners,
  workspaceCheckoutDetail,
  workspaceCheckoutPaths,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import type { WorkspaceRecord } from "@openducktor/contracts";
import { useWorkspaceActivity } from "@openducktor/frontend-core/workspace-activity/workspace-activity-context";
import { useNavigation, useRouter } from "expo-router";
import { memo, type ReactElement, useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { routes } from "@/navigation/routes";
import { SheetScreen } from "@/navigation/sheet-screen";
import { StatusLabel } from "@/ui/badge";
import { Button } from "@/ui/button";
import { haptics } from "@/ui/haptics";
import { Icon } from "@/ui/icon";
import { Screen } from "@/ui/screen";
import { SearchField } from "@/ui/search-field";
import { ErrorState } from "@/ui/states";
import { Callout } from "@/ui/callout";
import { RunnerIcon } from "@/features/runners/runner-field";
import { ListRow, ListSection } from "@/ui/surfaces";
import { Text } from "@/ui/text";
import { ListRefreshControl } from "@/ui/refresh-control";
import { usePullRefresh } from "@/ui/use-pull-refresh";
import { NoOpenWorkspaceState } from "./no-open-workspace";
import { workspaceBadgePresentations } from "./workspace-activity-badges";
import { WorkspaceTile } from "./workspace-tile";
import { closeScreen } from "@/navigation/close-screen";

const WorkspaceOption = memo(function WorkspaceOption({
  workspace,
  selected,
  onSelect,
}: {
  workspace: WorkspaceRecord;
  selected: boolean;
  onSelect: (workspaceId: string) => void;
}): ReactElement {
  const badges = workspaceBadgePresentations(useWorkspaceActivity(workspace.workspaceId));
  const paths = workspaceCheckoutDetail(workspace);
  const badgeText = badges.map((badge) => badge.accessibilityLabel).join(", ");
  return (
    <ListRow
      title={workspace.workspaceName}
      titleLines={1}
      leading={<WorkspaceTile workspace={workspace} size="lg" active={selected} />}
      meta={
        <>
          {paths ? (
            <Text
              variant={workspace.checkouts.length > 1 ? "footnote" : "monoSmall"}
              numberOfLines={1}
              ellipsizeMode="middle"
              style={styles.path}
            >
              {paths}
            </Text>
          ) : null}
          {badges.length > 0 ? (
            <View style={styles.badges}>
              {badges.map((badge) => (
                <StatusLabel
                  key={badge.key}
                  label={badge.label}
                  tone={badge.tone}
                  pulse={badge.key === "active"}
                />
              ))}
            </View>
          ) : null}
        </>
      }
      // A selected row shows the check mark of the list row; other rows show nothing.
      accessory="none"
      selected={selected}
      onPress={() => onSelect(workspace.workspaceId)}
      accessibilityLabel={[
        workspace.workspaceName,
        paths,
        selected ? "Shown" : null,
        badgeText || null,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint="Shows this workspace on this device."
    />
  );
});

const LIST_FOOTER = "Your choice changes only this device. Other clients keep their workspace.";

/** The list shows a search field from this many workspaces, as the desktop repository selector. */
const SEARCH_THRESHOLD = 7;

/** The desktop selector matches the workspace name and each folder of the repository path. */
const matchesWorkspace = (workspace: WorkspaceRecord, term: string): boolean =>
  [
    workspace.workspaceName,
    ...workspaceCheckoutPaths(workspace).flatMap((path) => path.split(/[\\/]/)),
  ].some((keyword) => keyword.toLowerCase().includes(term));

/** The runners of the selected workspace, as the desktop workspace menu shows them. */
function WorkspaceRunners({ workspace }: { workspace: WorkspaceRecord }): ReactElement | null {
  const router = useRouter();
  const { options, runnerId, reason, list, select } = useRunnerSelection(workspace);
  const choices = options.length > 1 ? options : [];
  const canLink = linkableRunners(workspace, list?.runners ?? []).length > 0;
  if (choices.length === 0 && !canLink) return null;
  return (
    <ListSection title={`Runner for ${workspace.workspaceName}`} footer={runnerId ? reason : null}>
      {choices.map((option) => (
        <ListRow
          key={option.runnerId}
          title={option.displayName}
          accessibilityLabel={runnerCaption(option)}
          leading={<RunnerIcon status={option.status} size={18} />}
          selected={option.runnerId === runnerId}
          accessory="none"
          onPress={() => select(option.runnerId)}
        />
      ))}
      {canLink ? (
        <ListRow
          title="Link another runner"
          accessory="chevron"
          leading={<Icon name="link-2" size={18} color="secondaryLabel" />}
          accessibilityHint="Choose a folder or clone the repository on another runner."
          onPress={() => router.push(routes.linkRunner(workspace.workspaceId))}
        />
      ) : null}
    </ListSection>
  );
}

function WorkspaceOptions(): ReactElement {
  const navigation = useNavigation();
  const { workspaces, selectedWorkspace, error, selectWorkspace, refreshWorkspaces } =
    useMobileWorkspaces();
  const { pulling, pull } = usePullRefresh(refreshWorkspaces);
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const shown = term
    ? workspaces.filter((workspace) => matchesWorkspace(workspace, term))
    : workspaces;

  const selectedId = selectedWorkspace?.workspaceId ?? null;
  const select = useCallback(
    (workspaceId: string) => {
      if (workspaceId !== selectedId) haptics.selection();
      selectWorkspace(workspaceId);
      closeScreen(navigation);
    },
    [navigation, selectWorkspace, selectedId],
  );

  if (workspaces.length === 0 && error) {
    return (
      <ErrorState title="Workspaces did not load" message={error} onRetry={refreshWorkspaces} />
    );
  }
  // A failed refresh keeps the last list, so its reason shows above the list.
  const staleReason = workspaces.length > 0 ? error : null;
  return (
    <ScrollView
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={<ListRefreshControl refreshing={pulling} onRefresh={pull} />}
    >
      {staleReason ? (
        <View style={styles.notice}>
          <Callout
            tone="warning"
            title="Workspaces could not refresh"
            message={staleReason}
            action={<Button icon="refresh" label="Retry" size="sm" variant="gray" onPress={pull} />}
          />
        </View>
      ) : null}
      {workspaces.length >= SEARCH_THRESHOLD ? (
        <View style={styles.search}>
          <SearchField
            value={query}
            onChangeText={setQuery}
            placeholder="Search workspaces"
            accessibilityLabel="Search workspaces"
          />
        </View>
      ) : null}
      {workspaces.length > 0 && shown.length === 0 ? (
        <Text variant="subhead" style={styles.empty}>
          No workspace matches the search.
        </Text>
      ) : null}
      {workspaces.length === 0 ? (
        <NoOpenWorkspaceState onLeave={() => closeScreen(navigation)} />
      ) : (
        <ListSection title="Open workspaces" footer={LIST_FOOTER}>
          {shown.map((workspace) => (
            <WorkspaceOption
              key={workspace.workspaceId}
              workspace={workspace}
              selected={workspace.workspaceId === selectedId}
              onSelect={select}
            />
          ))}
        </ListSection>
      )}
      {selectedWorkspace && !term ? <WorkspaceRunners workspace={selectedWorkspace} /> : null}
    </ScrollView>
  );
}

/**
 * The open workspaces of the host. Choosing one changes only this app; other clients keep the
 * workspace they show.
 */
export function WorkspaceSwitcherSheet(): ReactElement {
  const { isLoading } = useMobileWorkspaces();
  return (
    <SheetScreen
      title="Workspaces"
      draggable
      loading={isLoading}
      loadingLabel="Loading workspaces…"
    >
      <Screen background="sheet">
        <WorkspaceOptions />
      </Screen>
    </SheetScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { flexGrow: 1, paddingBottom: theme.space.xxxl },
  notice: { paddingHorizontal: theme.layout.screenPadding, paddingTop: theme.space.lg },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: theme.space.md, paddingTop: 2 },
  path: { color: theme.desktop.mutedForeground },
  search: { paddingHorizontal: theme.layout.screenPadding, paddingTop: theme.space.lg },
  empty: {
    paddingHorizontal: theme.layout.screenPadding + 4,
    paddingTop: theme.space.lg,
    color: theme.desktop.mutedForeground,
  },
}));
