import { z } from "zod";
import { RUNNER_SESSION_FOLDERS_CAPABILITY, runnerIdSchema } from "./runner-id-schemas";

export const WORKSPACE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const workspaceIdSchema = z
  .string()
  .trim()
  .min(1, "Workspace ID cannot be blank.")
  .regex(
    WORKSPACE_ID_PATTERN,
    "Workspace ID must contain only lowercase letters, digits, and single dashes.",
  );

/** The reserved ID of No project, the system workspace without a repository. */
export const NO_PROJECT_WORKSPACE_ID = "openducktor-no-project";
export const NO_PROJECT_WORKSPACE_NAME = "No project";

/**
 * Tells if a workspace is No project. Do not infer it from an empty `checkouts` list, because a
 * repository workspace can also have no checkout.
 */
export const isNoProjectWorkspace = (workspaceId: string): boolean =>
  workspaceId === NO_PROJECT_WORKSPACE_ID;

/** A workspace on the server. */
export const workspaceRefSchema = z.strictObject({
  workspaceId: workspaceIdSchema,
});
export type WorkspaceRef = z.infer<typeof workspaceRefSchema>;

/** The Git provider is on the server. An optional checkout supplies its remotes. */
export const workspaceProviderScopeSchema = workspaceRefSchema.extend({
  targetRunnerId: runnerIdSchema.optional(),
});
export type WorkspaceProviderScope = z.infer<typeof workspaceProviderScopeSchema>;

/** The checkout of a workspace on one runner. */
export const runnerWorkspaceRefSchema = z.strictObject({
  runnerId: runnerIdSchema,
  workspaceId: workspaceIdSchema,
});
export type RunnerWorkspaceRef = z.infer<typeof runnerWorkspaceRefSchema>;

/** Whether the version of a runner can work for a workspace. Only No project needs session folders. */
export const runnerSupportsWorkspace = (
  { capabilities }: { readonly capabilities: readonly string[] },
  workspaceId: string,
): boolean =>
  !isNoProjectWorkspace(workspaceId) || capabilities.includes(RUNNER_SESSION_FOLDERS_CAPABILITY);
