import {
  agentModelFavoriteEditSchema,
  customAgentRoleInputSchema,
  kanbanTaskCardViewSchema,
  settingsRunnerInputSchema,
  settingsPreviewInputSchema,
  settingsCommitInputSchema,
  workspaceConfigReadInputSchema,
  sidebarSessionGroupingSchema,
  themePreferenceSchema,
  workspaceAgentStudioStateSchema,
  workspaceAgentStudioStateActionSchema,
} from "@openducktor/contracts";
import { z } from "zod";
import type { HostRuntimeSettingsService } from "../../application/runtimes/host-runtime-service";
import type { WorkspaceSettingsService } from "../../application/workspaces/workspace-settings-service";
import { HostValidationError } from "../../effect/host-errors";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import {
  commandInputStringSchema,
  type CommandInputRecord,
  requireNoArgs,
  requireObjectArgs,
  parseCommandInput,
  requireParsedInput,
  requireString,
} from "./command-inputs";

const commandInputArraySchema = z.array(z.unknown());

const requireStringArray = (result: z.ZodSafeParseResult<unknown[]>, label: string): string[] => {
  if (!result.success) {
    throw new HostValidationError({
      message: `${label} must be an array of strings.`,
      field: label,
      cause: result.error,
    });
  }
  return result.data.map((entry, index) =>
    requireString(commandInputStringSchema.safeParse(entry), `${label}[${index}]`),
  );
};

const parseAgentStudioStateInput = (record: CommandInputRecord) => {
  const result = workspaceAgentStudioStateSchema.safeParse(record.state);
  if (result.success) return result.data;
  throw new HostValidationError({
    message: `workspace_replace_agent_studio_state state is invalid: ${result.error.message}`,
    field: "state",
    cause: result.error,
  });
};

export const createWorkspaceSettingsCommandHandlers = (
  workspaceSettingsService: Pick<
    WorkspaceSettingsService,
    | "getEffectiveRepoConfig"
    | "getSettingsSnapshot"
    | "listWorkspaces"
    | "listCustomAgentRoles"
    | "createCustomAgentRole"
    | "updateCustomAgentRole"
    | "deleteCustomAgentRole"
    | "reorderWorkspaces"
    | "replaceAgentStudioState"
    | "applyAgentStudioStateAction"
    | "selectWorkspace"
    | "getTheme"
    | "setTheme"
    | "updateAgentModelFavorites"
    | "updateKanbanTaskCardView"
    | "updateSidebarSessionGrouping"
  >,
  hostRuntimeService: Pick<HostRuntimeSettingsService, "previewSettings" | "saveSettings">,
) =>
  ({
    custom_agent_role_list: (args) => {
      requireNoArgs("custom_agent_role_list", args);
      return workspaceSettingsService.listCustomAgentRoles();
    },
    custom_agent_role_create: (args) =>
      workspaceSettingsService.createCustomAgentRole(
        customAgentRoleInputSchema.parse(
          requireObjectArgs("custom_agent_role_create", args, "input").input,
        ),
      ),
    custom_agent_role_update: (args) => {
      const record = requireObjectArgs("custom_agent_role_update", args, "input");
      return workspaceSettingsService.updateCustomAgentRole(
        requireString(commandInputStringSchema.safeParse(record.id), "id"),
        customAgentRoleInputSchema.parse(record.input),
      );
    },
    custom_agent_role_delete: (args) => {
      const record = requireObjectArgs("custom_agent_role_delete", args, "id");
      return workspaceSettingsService.deleteCustomAgentRole(
        requireString(commandInputStringSchema.safeParse(record.id), "id"),
      );
    },
    workspace_list: (args) => {
      requireNoArgs("workspace_list", args);
      return workspaceSettingsService.listWorkspaces();
    },
    workspace_select: (args) =>
      workspaceSettingsService.selectWorkspace(
        requireString(
          commandInputStringSchema.safeParse(
            requireObjectArgs("workspace_select", args, "workspaceId").workspaceId,
          ),
          "workspaceId",
        ),
      ),
    workspace_reorder: (args) => {
      const workspaceOrder = requireObjectArgs(
        "workspace_reorder",
        args,
        "workspaceOrder",
      ).workspaceOrder;
      return workspaceSettingsService.reorderWorkspaces(
        requireStringArray(commandInputArraySchema.safeParse(workspaceOrder), "workspaceOrder"),
      );
    },
    workspace_replace_agent_studio_state: (args) => {
      const record = requireObjectArgs("workspace_replace_agent_studio_state", args, "workspaceId");
      return workspaceSettingsService.replaceAgentStudioState(
        requireString(commandInputStringSchema.safeParse(record.workspaceId), "workspaceId"),
        parseAgentStudioStateInput(
          requireObjectArgs("workspace_replace_agent_studio_state", args, "state"),
        ),
      );
    },
    workspace_apply_agent_studio_state_action: (args) => {
      const record = requireObjectArgs("workspace_apply_agent_studio_state_action", args, "action");
      return workspaceSettingsService.applyAgentStudioStateAction(
        requireString(commandInputStringSchema.safeParse(record.workspaceId), "workspaceId"),
        requireParsedInput(workspaceAgentStudioStateActionSchema, record, "action"),
      );
    },
    workspace_get_repo_config: (args) => {
      const { workspaceId, targetRunnerId } = parseCommandInput(
        workspaceConfigReadInputSchema,
        args,
        "workspace_get_repo_config",
      );
      return workspaceSettingsService.getEffectiveRepoConfig(
        workspaceId,
        targetRunnerId == null ? "server" : "checkout",
      );
    },
    workspace_get_settings_snapshot: (args) => {
      parseCommandInput(settingsRunnerInputSchema, args ?? {}, "workspace_get_settings_snapshot");
      return workspaceSettingsService.getSettingsSnapshot();
    },
    workspace_preview_settings_snapshot_runtime: (args) =>
      hostRuntimeService.previewSettings(
        parseCommandInput(
          settingsPreviewInputSchema,
          args,
          "workspace_preview_settings_snapshot_runtime",
        ).snapshot,
      ),
    workspace_save_settings_snapshot: (args) => {
      const { snapshot, runtimeConfirmation } = parseCommandInput(
        settingsCommitInputSchema,
        args,
        "workspace_save_settings_snapshot",
      );
      return hostRuntimeService.saveSettings({ snapshot, runtimeConfirmation });
    },
    workspace_update_agent_model_favorites: (args) =>
      workspaceSettingsService.updateAgentModelFavorites(
        parseCommandInput(
          z.strictObject({ change: agentModelFavoriteEditSchema }),
          args,
          "workspace_update_agent_model_favorites",
        ).change,
      ),
    workspace_update_kanban_task_card_view: (args) =>
      workspaceSettingsService.updateKanbanTaskCardView(
        requireParsedInput(
          kanbanTaskCardViewSchema,
          requireObjectArgs("workspace_update_kanban_task_card_view", args, "taskCardView"),
          "taskCardView",
        ),
      ),
    workspace_update_sidebar_session_grouping: (args) =>
      workspaceSettingsService.updateSidebarSessionGrouping(
        requireParsedInput(
          sidebarSessionGroupingSchema,
          requireObjectArgs("workspace_update_sidebar_session_grouping", args, "grouping"),
          "grouping",
        ),
      ),
    get_theme: (args) => {
      requireNoArgs("get_theme", args);
      return workspaceSettingsService.getTheme();
    },
    set_theme: (args) =>
      workspaceSettingsService.setTheme(
        requireParsedInput(
          themePreferenceSchema,
          requireObjectArgs("set_theme", args, "theme"),
          "theme",
        ),
      ),
  }) satisfies HostCommandHandlerDefinitions;
