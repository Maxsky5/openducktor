import { z } from "zod";
import { globalConfigSchema } from "../config-schemas";
import { runtimeKindSchema } from "../agent-runtime-schemas";
import { disabledModelsSchema } from "../model-availability";
import type { SharedSettingField } from "../shared-repo-settings-schemas";
import { workspaceIdSchema, workspaceRefSchema } from "../workspace-id-schemas";
import { workspaceSessionSchema } from "../workspace-session-schemas";
import {
  emptyOperationInputSchema,
  voidOperationResultSchema,
  type RunnerLinkOperationSchema,
} from "./runner-operation-base";
import {
  serverAgentRuntimesSchema,
  serverConfigSchema,
  serverRepoConfigSchema,
} from "./server-settings-schemas";

// The server data that the services of a runner read: workspace settings, tasks, and saved
// Workspace Sessions. The server owns this data, so a runner reads it only with these requests.
// The settings hold only server values: a runner joins its own checkouts and runtime values.

const nonEmptyStringSchema = z.string().min(1);

/**
 * The saved settings of a workspace without the values that a shared settings file can supply. A
 * runner reads those values only through the settings resolution of the server.
 */
const localRepoConfigSchema = serverRepoConfigSchema.omit({
  defaultTargetBranch: true,
  branchPrefix: true,
  defaultModel: true,
  namingModel: true,
  agentDefaults: true,
  promptOverrides: true,
  promptAppends: true,
  actions: true,
  hooks: true,
  worktreeCopyPaths: true,
  environment: true,
} satisfies Record<SharedSettingField, true>);

/** The workspaces of one cross-workspace read. */
const workspaceScopesInputSchema = z.strictObject({ workspaces: z.array(workspaceRefSchema) });

/** The identity fields of a workspace, as the workspace catalog lists them. */
const workspaceCatalogRepoSchema = serverRepoConfigSchema.pick({
  workspaceId: true,
  workspaceName: true,
  abbreviation: true,
  tileColor: true,
  closed: true,
  removal: true,
});

/** The workspace identities and the catalog revision of the server. */
const workspaceCatalogSnapshotSchema = z.object({
  catalogRevision: z.number().int().nonnegative(),
  workspaces: z.array(workspaceCatalogRepoSchema),
  workspaceOrder: globalConfigSchema.shape.workspaceOrder,
  activeWorkspace: globalConfigSchema.shape.activeWorkspace,
});

/** A task with the working directories of its sessions. A runner reads which worktrees it owns. */
const taskWorktreeOwnerSchema = z.object({
  workspaceId: workspaceIdSchema,
  taskId: nonEmptyStringSchema,
  title: z.string(),
  sessionDirectories: z.array(z.string()),
});

/** The saved fields of a Workspace Session that decide if it needs a worktree. */
const workspaceSessionWorktreeOwnerSchema = z.object({
  workspaceId: workspaceIdSchema,
  workingDirectory: z.string(),
  id: workspaceSessionSchema.shape.id,
  runtimeKind: workspaceSessionSchema.shape.runtimeKind,
  runtimeProfileId: workspaceSessionSchema.shape.runtimeProfileId.optional(),
  externalSessionId: workspaceSessionSchema.shape.externalSessionId,
  generatedTitle: workspaceSessionSchema.shape.generatedTitle,
  manualTitle: workspaceSessionSchema.shape.manualTitle,
  archivedAt: workspaceSessionSchema.shape.archivedAt,
});

export const SERVER_READ_REQUESTS = {
  /** The saved settings of one workspace. */
  "settings.repoConfigRead": {
    input: z.strictObject({ workspaceId: workspaceIdSchema }),
    result: localRepoConfigSchema,
  },
  "settings.catalogSnapshotRead": {
    input: emptyOperationInputSchema,
    result: workspaceCatalogSnapshotSchema,
  },
  /** Without `workspaceIds`, the config has all workspaces. With `[]`, it has none. */
  "settings.configRead": {
    input: z.strictObject({ workspaceIds: z.array(workspaceIdSchema).optional() }),
    result: serverConfigSchema,
  },
  "settings.agentRuntimesRead": {
    input: emptyOperationInputSchema,
    result: serverAgentRuntimesSchema,
  },
  /** The models of a runtime that the server turns off for this runner. */
  "settings.disabledModelsRead": {
    input: z.strictObject({ runtimeKind: runtimeKindSchema }),
    result: disabledModelsSchema,
  },
  /** The tasks of the workspaces in any state, also in a closed workspace. */
  "tasks.worktreeOwnershipRead": {
    input: workspaceScopesInputSchema,
    result: z.array(taskWorktreeOwnerSchema),
  },
  "tasks.ownerCheck": {
    input: z.strictObject({ workspaceId: workspaceIdSchema, taskId: nonEmptyStringSchema }),
    result: voidOperationResultSchema,
  },
  "workspaceSessions.get": {
    input: z.strictObject({ workspaceId: workspaceIdSchema, sessionId: nonEmptyStringSchema }),
    result: workspaceSessionSchema,
  },
  "workspaceSessions.worktreeOwnershipRead": {
    input: workspaceScopesInputSchema,
    result: z.array(workspaceSessionWorktreeOwnerSchema),
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
