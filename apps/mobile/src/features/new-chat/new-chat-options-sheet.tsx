import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { workspaceCheckoutDetail } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { runnerCaption } from "@openducktor/frontend-core/connection/runner-selection";
import type { useWorkspaceDraftRunner } from "@openducktor/frontend-core/workspace-sessions/create/use-workspace-draft-runner";
import {
  type GitTargetBranch,
  type RuntimeKind,
  type RuntimeProfileId,
  UPSTREAM_TARGET_BRANCH,
  type WorkspaceRecord,
  type WorkspaceSessionLocation,
} from "@openducktor/contracts";
import type { WorkspaceSessionDraftOptions } from "@openducktor/frontend-core/drafts/new-workspace-session-draft-store";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  canonicalTargetBranch,
  targetBranchFromSelection,
  targetBranchSelectionValue,
} from "@openducktor/frontend-core/lib/target-branch";
import { useSessionMcpCapability } from "@openducktor/frontend-core/session-mcp/session-mcp-capabilities";
import {
  countSessionMcpOverrides,
  resolveDraftMcpTarget,
} from "@openducktor/frontend-core/session-mcp/session-mcp-overrides";
import type { WorkspaceSessionDraftOptionsModel } from "@openducktor/frontend-core/workspace-sessions/create/use-workspace-session-draft-core";
import { NO_CUSTOM_AGENT_ROLE } from "@openducktor/frontend-core/workspace-sessions/create/workspace-session-role-choices";
import {
  worktreeDirectoryName,
  worktreeFolderName,
} from "@openducktor/frontend-core/workspace-sessions/create/workspace-session-worktree-rules";
import { type ReactElement, useMemo, useState } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { BranchPickerSheet } from "@/features/branches/branch-picker-sheet";
import { NO_PROJECT_ICON } from "@/features/workspaces/workspace-tile";
import { useModelFavorites } from "@/features/model-picker/use-model-favorites";
import { EffortField, ModelField, SpeedField } from "@/features/model-picker/model-field";
import { effortPlaceholder, modelSummary } from "@/features/model-picker/model-field-model";
import { EditableSessionMcpSheet } from "@/features/session-mcp/session-mcp-editable-sheet";
import { verticalTouchSlop } from "@/theme/tokens";
import { ActionMenu } from "@/ui/action-menu";
import { RunnerIcon, RunnerLabel } from "@/features/runners/runner-field";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { FormBody, FormField, MenuSelect } from "@/ui/form-rows";
import { Icon, type IconName } from "@/ui/icon";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import type { OptionChoice } from "@/ui/option-picker-model";
import { OptionPickerSheet } from "@/ui/option-picker-sheet";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { LocationOptionsSheet } from "./new-chat-location-sheet";
import { canSelectRunner } from "@openducktor/frontend-core/queries/runners";
import { roleChipText, roleOptionChoices } from "./new-chat-role-options";
import type { NewChatModel } from "./use-new-chat-model";

const CHIP_HEIGHT = 32;
const CHIP_SLOP = verticalTouchSlop(CHIP_HEIGHT);

type OpenOptionSheet = "workspace" | "location" | "target" | "role" | "mcp" | null;

const targetLabel = (target: GitTargetBranch): string =>
  target.branch === UPSTREAM_TARGET_BRANCH ? "Tracked upstream" : canonicalTargetBranch(target);

const locationChipLabel = (options: WorkspaceSessionDraftOptions): string => {
  if (options.location === "local_repo_root") return "Current checkout";
  if (options.location === "existing_worktree") {
    return options.existingWorktreeDirectory
      ? worktreeFolderName(options.existingWorktreeDirectory)
      : "Existing worktree";
  }
  if (options.worktree.mode === "from_branch") {
    return options.worktree.branchName || "New worktree";
  }
  const dir = worktreeDirectoryName(options.worktree.name);
  return dir ? `Worktree: ${dir}` : "New worktree";
};

const locationChipIcon = (location: WorkspaceSessionLocation): IconName => {
  if (location === "local_repo_root") return "folder";
  if (location === "existing_worktree") return "folder-git-2";
  return "git-branch";
};

function OptionChip({
  icon,
  leading,
  label,
  hasError = false,
  disabled,
  accessibilityLabel,
  onPress,
}: {
  icon?: IconName;
  leading?: ReactElement;
  label: string;
  hasError?: boolean | undefined;
  disabled: boolean;
  accessibilityLabel: string;
  onPress?: () => void;
}): ReactElement {
  return (
    <Touchable
      feedback="scale"
      onPress={() => {
        blurFocusedField();
        onPress?.();
      }}
      disabled={disabled}
      radius={999}
      hitSlop={CHIP_SLOP}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={[styles.chip, hasError ? styles.chipError : null]}
    >
      {leading ??
        (icon ? <Icon name={icon} size={13} color={hasError ? "red" : "secondaryLabel"} /> : null)}
      <Text
        variant="footnote"
        weight="medium"
        numberOfLines={1}
        style={hasError ? styles.chipErrorLabel : styles.chipLabel}
      >
        {label}
      </Text>
      <Icon name="chevron-down" size={12} color={hasError ? "red" : "tertiaryLabel"} />
    </Touchable>
  );
}

function RunnerChip({
  runner,
  disabled,
}: {
  runner: ReturnType<typeof useWorkspaceDraftRunner>;
  disabled: boolean;
}) {
  const { choice, selectRunner } = runner;
  const selected = choice.runner;
  const caption = selected ? runnerCaption(selected) : null;
  if (!canSelectRunner(choice)) {
    return selected ? <RunnerLabel runnerId={selected.runnerId} /> : null;
  }
  return (
    <ActionMenu
      title="Runner"
      items={choice.options.map((item) => ({
        id: item.runnerId,
        title: item.displayName,
        leading: <RunnerIcon status={item.status} size={16} />,
        accessibilityLabel: runnerCaption(item),
        checked: item.runnerId === choice.runnerId,
      }))}
      disabled={disabled}
      onSelect={selectRunner}
    >
      <OptionChip
        leading={
          <View style={styles.runnerIcon}>
            <RunnerIcon status={selected?.status} size={13} />
          </View>
        }
        label={selected?.displayName ?? "Select runner"}
        hasError={Boolean(choice.runnerId && !selected)}
        accessibilityLabel={caption ? `Runner: ${caption}` : "Select a runner"}
        disabled={disabled}
      />
    </ActionMenu>
  );
}

/** The chips of the work location and the target branch. */
function RepositoryOptionChips({
  optionsModel: { options, effectiveTargetBranch, fieldErrors },
  disabled,
  onOpen,
}: {
  optionsModel: WorkspaceSessionDraftOptionsModel;
  disabled: boolean;
  onOpen: (sheet: OpenOptionSheet) => void;
}): ReactElement {
  const location = locationChipLabel(options);
  const target = effectiveTargetBranch ? targetLabel(effectiveTargetBranch) : null;
  return (
    <>
      <OptionChip
        icon={locationChipIcon(options.location)}
        label={location}
        hasError={Boolean(
          fieldErrors.worktreeName || fieldErrors.worktreeBranch || fieldErrors.existingWorktree,
        )}
        disabled={disabled}
        accessibilityLabel={`Work location: ${location}`}
        onPress={() => onOpen("location")}
      />
      <OptionChip
        icon="git-compare"
        label={target ?? "Target branch"}
        hasError={Boolean(fieldErrors.targetBranch)}
        disabled={disabled}
        accessibilityLabel={`Target branch: ${target ?? "Unset"}`}
        onPress={() => onOpen("target")}
      />
    </>
  );
}

/** The sheets of the work location and the target branch. */
function RepositoryOptionSheets({
  optionsModel,
  disabled,
  openSheet,
  onClose,
}: {
  optionsModel: WorkspaceSessionDraftOptionsModel;
  disabled: boolean;
  openSheet: OpenOptionSheet;
  onClose: () => void;
}): ReactElement {
  const { branches, effectiveTargetBranch, targetBranchChoices, onSelectTargetBranch } =
    optionsModel;
  return (
    <>
      <LocationOptionsSheet
        visible={openSheet === "location"}
        onClose={onClose}
        optionsModel={optionsModel}
        disabled={disabled}
      />
      <BranchPickerSheet
        visible={openSheet === "target"}
        title="Target branch"
        hint="Compare this session's changes with this branch."
        choices={targetBranchChoices}
        error={branches.error}
        onRetry={() => void branches.refetch()}
        selected={effectiveTargetBranch ? targetBranchSelectionValue(effectiveTargetBranch) : null}
        onSelect={(value) => onSelectTargetBranch(targetBranchFromSelection(value))}
        onClose={onClose}
      />
    </>
  );
}

/**
 * Compact option chips above the draft composer, with native in-place sheets for work location,
 * worktree choices, target branch, role, and workspace switching. No project has no work location
 * and no target branch.
 */
export function NewChatOptionChips({
  runner,
  workspace,
  workspaces,
  runtimeKind,
  runtimeProfileId,
  optionsModel,
  disabled,
  onSwitchWorkspace,
}: {
  workspace: WorkspaceRecord;
  runner: ReturnType<typeof useWorkspaceDraftRunner>;
  workspaces: readonly WorkspaceRecord[];
  runtimeKind: RuntimeKind | null;
  runtimeProfileId?: RuntimeProfileId | undefined;
  optionsModel: WorkspaceSessionDraftOptionsModel;
  disabled: boolean;
  onSwitchWorkspace: (workspaceId: string) => void;
}): ReactElement {
  const [openSheet, setOpenSheet] = useState<OpenOptionSheet>(null);
  const closeSheet = () => setOpenSheet(null);
  const supportsSessionMcp = useSessionMcpCapability();
  const showsRepository = hasRepository(workspace);

  const {
    options,
    roles,
    fieldErrors,
    selectedRoleName,
    roleChoices: draftRoleChoices,
    onSelectRole,
    onChangeMcpServerOverrides,
  } = optionsModel;

  // Every chip keeps its place for each runner. An offline runner only disables them.
  const optionsDisabled = disabled || !runner.choice.ready;
  const mcpOverrideCount = countSessionMcpOverrides(options.mcpServerOverrides);
  const mcpChipLabel = mcpOverrideCount > 0 ? `MCP (${mcpOverrideCount})` : "MCP";
  const mcpTarget = useMemo(() => resolveDraftMcpTarget(options), [options]);
  const roleChip = roleChipText(selectedRoleName, options.customAgentRoleId);

  const roleChoices = useMemo<OptionChoice[] | undefined>(
    () => (draftRoleChoices ? roleOptionChoices(draftRoleChoices) : undefined),
    [draftRoleChoices],
  );

  const workspaceChoices = useMemo<OptionChoice[]>(
    () =>
      workspaces.map((entry) => ({
        value: entry.workspaceId,
        label: entry.workspaceName,
        detail: workspaceCheckoutDetail(entry),
      })),
    [workspaces],
  );

  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.chipRow}
      >
        {workspaces.length > 1 ? (
          <OptionChip
            icon={showsRepository ? "folder-open" : NO_PROJECT_ICON}
            label={workspace.workspaceName}
            disabled={disabled}
            accessibilityLabel={`Workspace: ${workspace.workspaceName}`}
            onPress={() => setOpenSheet("workspace")}
          />
        ) : null}
        {runner.choice.showRunner ? <RunnerChip runner={runner} disabled={disabled} /> : null}
        {showsRepository ? (
          <RepositoryOptionChips
            optionsModel={optionsModel}
            disabled={optionsDisabled}
            onOpen={setOpenSheet}
          />
        ) : null}
        <OptionChip
          icon="bot"
          label={roleChip.label}
          hasError={Boolean(fieldErrors.role)}
          disabled={optionsDisabled}
          accessibilityLabel={roleChip.accessibilityLabel}
          onPress={() => setOpenSheet("role")}
        />
        {supportsSessionMcp ? (
          <OptionChip
            icon="cable"
            label={mcpChipLabel}
            disabled={optionsDisabled || !runtimeKind}
            accessibilityLabel={`MCP servers: ${mcpChipLabel}`}
            onPress={() => setOpenSheet("mcp")}
          />
        ) : null}
      </ScrollView>

      <OptionPickerSheet
        visible={openSheet === "workspace"}
        title="Workspace"
        searchPlaceholder="Search workspaces"
        choices={workspaceChoices}
        selected={workspace.workspaceId}
        emptyMessage="No workspaces are open."
        onSelect={onSwitchWorkspace}
        onClose={closeSheet}
      />

      {showsRepository ? (
        <RepositoryOptionSheets
          optionsModel={optionsModel}
          disabled={disabled}
          openSheet={openSheet}
          onClose={closeSheet}
        />
      ) : null}

      <OptionPickerSheet
        visible={openSheet === "role"}
        title="Role"
        searchPlaceholder="Search roles"
        hint="Choose an optional built-in role or a custom role from host settings."
        choices={roleChoices}
        error={roles.error}
        errorTitle="Roles did not load"
        loadingLabel="Loading roles…"
        onRetry={() => void roles.refetch()}
        selected={options.customAgentRoleId ?? NO_CUSTOM_AGENT_ROLE}
        emptyMessage="This host has no roles."
        onSelect={onSelectRole}
        onClose={closeSheet}
      />

      {supportsSessionMcp ? (
        <EditableSessionMcpSheet
          visible={openSheet === "mcp"}
          onClose={closeSheet}
          workspace={runner.access}
          runtimeKind={runtimeKind}
          runtimeProfileId={runtimeProfileId}
          target={mcpTarget}
          overrides={options.mcpServerOverrides}
          onChangeOverrides={onChangeMcpServerOverrides}
          disabled={disabled}
        />
      ) : null}
    </>
  );
}

/** In-place sheet for picking the draft's runtime, model, effort, speed, and profile. */
export function DraftModelOptionsSheet({
  runnerId,
  visible,
  onClose,
  model,
  repoConfig,
  disabled,
}: {
  runnerId: string | null;
  visible: boolean;
  onClose: () => void;
  model: NewChatModel;
  repoConfig: WorkspaceSessionDraftOptionsModel["repoConfig"];
  disabled: boolean;
}): ReactElement {
  const favoriteState = useModelFavorites(runnerId);
  const modelName = modelSummary(model.runtimes, model.selection).title;
  return (
    <InPlaceSheet visible={visible} title="Message Options" onClose={onClose}>
      <FormBody>
        <ModelField
          runnerId={runnerId}
          runtimes={model.runtimes}
          favoriteState={favoriteState}
          selection={model.selection}
          placeholder="Select a model"
          disabled={disabled}
          error={model.error}
          onOpen={model.onCatalogSelectorOpen}
          onChoose={model.selectModel}
        />
        {repoConfig.isError ? (
          <Callout
            tone="destructive"
            title="The Default Model did not load"
            message={errorMessage(repoConfig.error)}
            action={
              <Button
                label="Retry"
                variant="gray"
                size="sm"
                onPress={() => void repoConfig.refetch()}
              />
            }
          />
        ) : null}
        <EffortField
          effort={{
            options: model.variantOptions,
            value: model.selection?.variant,
            placeholder: effortPlaceholder({
              loading: model.state.kind === "loading",
              hasModel: model.selection !== null,
            }),
            caption: modelName ?? "Effort",
            disabled,
            onSelect: model.handleSelectVariant,
          }}
        />
        <SpeedField
          key={model.speed?.key}
          control={model.speed}
          caption={modelName ?? "Speed"}
          disabled={disabled}
        />
        {model.supportsProfiles ? (
          <FormField label="Agent">
            <MenuSelect
              title="Agent"
              icon="bot"
              choices={model.agentProfileOptions}
              selected={model.selection?.profileId}
              placeholder="Default agent"
              disabled={disabled}
              onSelect={model.handleSelectAgentProfile}
            />
          </FormField>
        ) : null}
      </FormBody>
    </InPlaceSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  chipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.xs,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.xs,
  },
  chip: {
    minHeight: CHIP_HEIGHT,
    maxWidth: 200,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    borderRadius: theme.radius.pill,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  // The status dot is wider than the icon, so it needs its own space before the name.
  runnerIcon: { paddingEnd: 2 },
  chipError: {
    borderColor: theme.colors.redBorder,
    backgroundColor: theme.colors.redSoft,
  },
  chipLabel: {
    flexShrink: 1,
    color: theme.colors.label,
  },
  chipErrorLabel: {
    flexShrink: 1,
    color: theme.colors.redText,
  },
}));
