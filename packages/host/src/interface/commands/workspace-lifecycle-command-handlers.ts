import { workspaceResolvePathInputSchema } from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import type { WorkspaceLifecycleService } from "../../application/workspaces/workspace-lifecycle-service";
import type { WorkspaceSettingsService } from "../../application/workspaces/workspace-settings-service";
import { HostValidationError } from "../../effect/host-errors";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { commandInputStringSchema, parseCommandInput, requireNoArgs } from "./command-inputs";
import { parseRepoPathInput } from "./task-command-inputs";

const workspaceRemoveInputSchema = z.object({
  workspaceId: commandInputStringSchema,
  removeTaskWorktrees: z.boolean(),
});

export const createWorkspaceLifecycleCommandHandlers = (
  workspaceSettingsService: Pick<
    WorkspaceSettingsService,
    "getWorkspaceCatalog" | "resolveWorkspacePath"
  >,
  lifecycleService: Pick<
    WorkspaceLifecycleService,
    "closeWorkspace" | "reopenWorkspace" | "removeWorkspace"
  >,
) =>
  ({
    workspace_catalog_get: (args) => {
      requireNoArgs("workspace_catalog_get", args);
      return workspaceSettingsService.getWorkspaceCatalog();
    },
    workspace_resolve_path: (args) =>
      workspaceSettingsService.resolveWorkspacePath(
        parseCommandInput(workspaceResolvePathInputSchema, args, "workspace_resolve_path").repoPath,
      ),
    workspace_close: (args) =>
      lifecycleService.closeWorkspace(parseRepoPathInput(args, "workspace_close input")),
    workspace_reopen: (args) =>
      lifecycleService.reopenWorkspace(parseRepoPathInput(args, "workspace_reopen input")),
    workspace_remove: (args) => {
      const parsed = workspaceRemoveInputSchema.safeParse(args);
      if (!parsed.success) {
        throw new HostValidationError({
          message: `workspace_remove input is invalid: ${parsed.error.message}`,
          field: "args",
          cause: parsed.error,
        });
      }
      return lifecycleService.removeWorkspace(parsed.data).pipe(
        Effect.map(({ catalog, result }) => ({
          catalog,
          removedWorktrees: result.removedWorktrees,
        })),
      );
    },
  }) satisfies HostCommandHandlerDefinitions;
