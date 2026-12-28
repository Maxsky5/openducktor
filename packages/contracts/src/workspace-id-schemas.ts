import { z } from "zod";
import { runnerIdSchema } from "./runner-id-schemas";

export const WORKSPACE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const workspaceIdSchema = z
  .string()
  .trim()
  .min(1, "Workspace ID cannot be blank.")
  .regex(
    WORKSPACE_ID_PATTERN,
    "Workspace ID must contain only lowercase letters, digits, and single dashes.",
  );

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
