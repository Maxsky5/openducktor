import { plural } from "@openducktor/frontend-core/lib/plural";
import {
  DEFAULT_MODEL_LIST_FILTERS,
  type ModelListFilters,
  type ModelListRow,
} from "@openducktor/frontend-core/models/model-list";
import {
  type ModelEditQuestion,
  modelListEmptyText,
  MODELS_UNSUPPORTED_TEXT,
  modelUsesWarning,
} from "@openducktor/frontend-core/models/model-page-text";
import { useModelListFilters } from "@openducktor/frontend-core/models/use-model-list-filters";
import { type ModelsPage, useModelsPage } from "@openducktor/frontend-core/models/use-models-page";
import { type ReactElement, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { RunnerIcon } from "@/features/runners/runner-field";
import { useCommandGate } from "@/host-session/active-session-context";
import { useTabBarSpace } from "@/navigation/tab-bar/tab-bar-metrics";
import { ActionMenu } from "@/ui/action-menu";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { type ConfirmOptions, ConfirmModal } from "@/ui/confirm-dialog";
import { FlashList } from "@/ui/flash-list";
import { MenuSelect } from "@/ui/form-rows";
import { Icon } from "@/ui/icon";
import { Screen } from "@/ui/screen";
import { SearchField } from "@/ui/search-field";
import { SettingsSection } from "@/ui/settings-layout";
import { EmptyState, LoadingState } from "@/ui/states";
import { Text } from "@/ui/text";
import { ModelDefaultsSection } from "./model-defaults-section";
import { ModelGroupRow, ModelListPlaceholder, ModelListRowView } from "./model-list-row";
import { LOADING_MODELS, type ModelsListItem, modelsListItems } from "./model-list-rows";

const ALL = "all";

const STATUSES: readonly { value: ModelListFilters["status"]; label: string }[] = [
  { value: "all", label: "All models" },
  { value: "enabled", label: "On" },
  { value: "disabled", label: "Off" },
  { value: "favorites", label: "Favorites" },
  { value: "exceptions", label: "Exceptions" },
];

const keyOf = (item: ModelsListItem): string => item.key;
const typeOf = (item: ModelsListItem): string => item.type;

/** Selects all runners or one runner, and removes the exceptions of that runner. */
function LevelField({ page }: { page: ModelsPage }): ReactElement | null {
  const { levels, runner, runnerId, selectLevel, resetExceptions } = page;
  if (!levels.length) return null;
  const exceptions = levels.find((row) => row.runnerId === runnerId)?.exceptions ?? 0;
  return (
    <View style={styles.level}>
      <MenuSelect
        title="Runner"
        placeholder="All runners"
        leading={
          runner ? (
            <RunnerIcon status={runner.status} size={16} />
          ) : (
            <Icon name="layers" size={16} color="tertiaryLabel" />
          )
        }
        selected={runnerId ?? ALL}
        choices={[
          {
            value: ALL,
            label: "All runners",
            leading: <Icon name="layers" size={16} color="tertiaryLabel" />,
          },
          ...levels.map(({ runnerId: id, displayName, status, exceptions: count }) => ({
            value: id,
            // The reset button names the exceptions of the selected runner.
            label:
              count && id !== runnerId
                ? `${displayName} · ${plural(count, "exception")}`
                : displayName,
            leading: <RunnerIcon status={status} size={16} />,
          })),
        ]}
        onSelect={(value) => selectLevel(value === ALL ? null : value)}
      />
      {exceptions ? (
        <Button
          icon="rotate-ccw"
          label={`Reset ${plural(exceptions, "exception")}`}
          variant="outline"
          size="sm"
          command
          onPress={resetExceptions}
        />
      ) : null}
    </View>
  );
}

/** Failures of the page and what limits the models of a runner. */
function PageNotices({ page }: { page: ModelsPage }): ReactElement | null {
  const { state, note, catalogFailure, failure } = page;
  if (!state.readError && !failure && !catalogFailure && !note) return null;
  return (
    <View style={styles.notices}>
      {state.readError ? (
        <Callout
          tone="destructive"
          title="The model settings did not load"
          message={state.readError}
          action={
            <Button
              icon="refresh"
              label="Retry"
              variant="gray"
              size="sm"
              onPress={state.retryRead}
            />
          }
        />
      ) : null}
      {failure ? (
        <Callout
          tone="destructive"
          title={failure.title}
          message={failure.message}
          action={
            <Button
              icon="refresh"
              label="Save again"
              variant="gray"
              size="sm"
              command
              onPress={page.retryFailures}
            />
          }
        />
      ) : null}
      {catalogFailure ? (
        <Callout
          tone="destructive"
          message={catalogFailure.message}
          action={
            <Button
              icon="refresh"
              label="Retry"
              variant="gray"
              size="sm"
              onPress={catalogFailure.retry}
            />
          }
        />
      ) : null}
      {note ? (
        <Text variant="footnote" tone="tertiary">
          {note}
        </Text>
      ) : null}
    </View>
  );
}

/** The search, the filters and the actions on the shown models. */
function ModelListToolbar({
  list: { filters, setFilters, visibleGroups, openGroups, setAllOpen },
  rows,
  onTurn,
}: {
  list: ReturnType<typeof useModelListFilters>;
  rows: readonly ModelListRow[];
  onTurn: (rows: readonly ModelListRow[], enabled: boolean) => void;
}): ReactElement {
  const shown = plural(rows.length, "model");
  return (
    <SettingsSection
      title="Available models"
      trailing={
        <ActionMenu
          title="Actions"
          items={[
            {
              id: "on",
              title: `Turn on ${shown}`,
              icon: "check-check",
              command: true,
              disabled: rows.every((row) => row.enabled),
            },
            {
              id: "off",
              title: `Turn off ${shown}`,
              icon: "circle-minus",
              command: true,
              disabled: rows.every((row) => !row.enabled),
            },
            {
              id: "expand",
              title: "Expand all providers",
              icon: "chevron-up-down",
              disabled: openGroups.size === visibleGroups.length,
            },
            {
              id: "collapse",
              title: "Collapse all providers",
              icon: "chevrons-down-up",
              disabled: !openGroups.size,
            },
          ]}
          disabled={!rows.length}
          onSelect={(id) => {
            if (id === "on" || id === "off") onTurn(rows, id === "on");
            else setAllOpen(id === "expand");
          }}
        >
          <Button
            label="Actions"
            trailingIcon="chevron-down"
            variant="outline"
            size="sm"
            disabled={!rows.length}
            onPress={() => {}}
          />
        </ActionMenu>
      }
    >
      <SearchField
        value={filters.search}
        onChangeText={(search) => setFilters({ search })}
        placeholder="Search models"
        accessibilityLabel="Search models"
      />
      <MenuSelect
        title="Status"
        placeholder="All models"
        choices={STATUSES}
        selected={filters.status}
        onSelect={(value) =>
          setFilters({
            status: STATUSES.find((entry) => entry.value === value)?.value ?? "all",
          })
        }
      />
    </SettingsSection>
  );
}

const listText = (lines: readonly string[]): string => lines.map((line) => `• ${line}`).join("\n");

/** The defaults that break, and the ones that did not load. */
const turnOffMessage = ({ uses, failures }: ModelEditQuestion): string =>
  [
    ...(uses.length ? [`${modelUsesWarning(uses)}\n${listText(uses)}`] : []),
    ...(failures.length
      ? [
          `Could not check every default model. Cancel and try again to check them:\n${listText(failures)}`,
        ]
      : []),
  ].join("\n\n");

const turnOffQuestion = (question: ModelEditQuestion): ConfirmOptions => ({
  title: question.title,
  message: turnOffMessage(question),
  confirmLabel: question.action,
  icon: question.isReset ? "rotate-ccw" : "circle-minus",
  destructive: true,
});

function ModelsContent({ page }: { page: ModelsPage }): ReactElement {
  const tabBarSpace = useTabBarSpace({ automaticInsets: true });
  const disabled = !useCommandGate().open;
  const { state, groups, uses, runnerName, selectLevel, setEnabled, setFavorite } = page;
  const list = useModelListFilters(groups);
  const { visibleGroups, shownFilters, openGroups, toggleGroup } = list;
  const ready = state.settings !== null;
  const items = useMemo((): ModelsListItem[] => {
    if (!ready) return [];
    if (page.isLoadingModels) return [LOADING_MODELS];
    return modelsListItems(visibleGroups, { groups, openGroups, uses, runnerName });
  }, [groups, openGroups, page.isLoadingModels, ready, runnerName, uses, visibleGroups]);
  const rows = visibleGroups.flatMap((group) => group.rows);

  const renderItem = ({ item }: { item: ModelsListItem }) => {
    switch (item.type) {
      case "group":
        return (
          <ModelGroupRow
            item={item}
            disabled={disabled}
            onOpen={toggleGroup}
            onToggle={setEnabled}
          />
        );
      case "loading":
        return <ModelListPlaceholder item={item} />;
      case "model":
        return (
          <ModelListRowView
            item={item}
            page={page}
            disabled={disabled}
            onToggle={(row) => setEnabled([row], !row.enabled)}
            onStar={(row) => setFavorite(row.model, !row.favorite)}
            onOpenRunner={selectLevel}
          />
        );
    }
  };
  return (
    <FlashList
      data={items}
      keyExtractor={keyOf}
      getItemType={typeOf}
      renderItem={renderItem}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      // The tab bar sets this end padding. It changes only on rotation and moves no row.
      // react-doctor-disable-next-line react-doctor/rn-scrollview-dynamic-padding
      contentContainerStyle={{ paddingBottom: tabBarSpace }}
      ListHeaderComponent={
        <View style={styles.header}>
          <LevelField page={page} />
          <PageNotices page={page} />
          {ready ? (
            <>
              <ModelDefaultsSection page={page} disabled={disabled} onOpenRunner={selectLevel} />
              <ModelListToolbar list={list} rows={rows} onTurn={setEnabled} />
            </>
          ) : null}
        </View>
      }
      ListEmptyComponent={
        state.isLoading ? (
          <LoadingState label="Loading models" />
        ) : !ready ? null : groups.length ? (
          <EmptyState
            icon="search-x"
            title="No results"
            message={modelListEmptyText(shownFilters, page.runnerId)}
            action={
              <Button
                label="Show all models"
                variant="outline"
                size="sm"
                onPress={() => list.setFilters(DEFAULT_MODEL_LIST_FILTERS)}
              />
            }
          />
        ) : (
          <EmptyState
            icon="brain"
            title="No models"
            message="Turn on a runtime in Settings on the host."
          />
        )
      }
    />
  );
}

/** The models of every runner, as the desktop Models settings. Each change saves at once. */
export function ModelsScreen(): ReactElement {
  const { workspaces } = useMobileWorkspaces();
  const page = useModelsPage(workspaces);
  const { question, cancelEdit, confirmEdit } = page;
  return (
    <Screen background="grouped">
      <ConfirmModal
        question={question && turnOffQuestion(question)}
        onAnswer={(confirmed) => (confirmed ? confirmEdit() : cancelEdit())}
      />
      {page.state.isSupported ? (
        <ModelsContent page={page} />
      ) : (
        <View style={styles.unsupported}>
          <Callout tone="warning" title="Models unavailable" message={MODELS_UNSUPPORTED_TEXT} />
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create((theme) => ({
  header: {
    gap: theme.space.xl,
    paddingHorizontal: theme.layout.screenPadding,
    paddingTop: theme.space.lg,
    // The space over the card of the providers, as between the filters.
    paddingBottom: theme.space.md,
  },
  level: { gap: theme.space.sm },
  notices: { gap: theme.space.md },
  unsupported: { padding: theme.layout.screenPadding },
}));
