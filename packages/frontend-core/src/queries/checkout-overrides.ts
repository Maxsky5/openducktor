import {
  machineEditsSchema,
  type MachineEdits,
  type RepoSharedSettingsReview,
  type SharedSettingSource,
} from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useHostClient } from "../connection/client-connection-react";
import { useSingleFlightMutation } from "../lib/use-single-flight";
import type { WorkspaceCheckoutRef } from "../workspaces/workspace-runner";
import { checkoutMutationKey } from "../workspaces/checkout-setup";
import { sharedRepoFilesQueryKeys } from "./shared-repo-files";
import { workspaceQueryKeys } from "./workspace";

const labels = {
  default: "OpenDucktor default",
  local: "Original checkout",
  local_override: "Server override",
  shared: "Shared file",
  server: "Server override",
  runner: "Runner override",
} satisfies Record<SharedSettingSource, string>;

export type ListOverride = "beforeWorktreeRemoval" | "worktreeCopyPaths";
export type SaveOverride = (overrides: MachineEdits, done?: () => void) => void;

export function useCheckoutListOverride(
  review: RepoSharedSettingsReview,
  name: ListOverride,
  save: SaveOverride,
) {
  const [draft, setDraft] = useState<string | null>(null);
  const saved =
    name === "beforeWorktreeRemoval"
      ? review.effective.hooks.beforeWorktreeRemoval
      : review.effective.worktreeCopyPaths;
  const value = draft ?? saved.join("\n");
  const overridden = review.overrides[name] !== undefined;
  const reset = () => setDraft(null);
  return {
    value,
    setDraft,
    reset,
    overridden,
    changed: draft !== null,
    canSave: !overridden || draft !== null,
    save: () => {
      const lines = value
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean);
      save({ [name]: { type: "set", value: lines } }, reset);
    },
    clear: () => save({ [name]: { type: "clear" } }, reset),
  };
}

export function checkoutSource(
  review: RepoSharedSettingsReview,
  name: ListOverride | "actions" | "environment",
  entry?: string,
) {
  if (review.blocked?.names.includes(name)) return "Blocked";
  const row = review.sources.find(
    (source) =>
      source.name === name && ("entry" in source ? source.entry === entry : entry === undefined),
  );
  return row ? labels[row.source] : labels.default;
}

export type WorkspaceOverride =
  | { scope: WorkspaceCheckoutRef; overrides: MachineEdits }
  | { workspaceId: string; environment: NonNullable<MachineEdits["environment"]> };

export function useSaveWorkspaceOverride() {
  const client = useQueryClient();
  const host = useHostClient();
  return useSingleFlightMutation({
    mutationKey: checkoutMutationKey,
    mutationFn: async (request: WorkspaceOverride) => {
      const scope = "scope" in request ? request.scope : null;
      const workspaceId = "scope" in request ? request.scope.workspaceId : request.workspaceId;
      const validation = machineEditsSchema.safeParse(
        "scope" in request ? request.overrides : { environment: request.environment },
      );
      if (!validation.success)
        throw new Error(validation.error.issues.map((issue) => issue.message).join(" "));
      const patch =
        "scope" in request
          ? {
              checkout: {
                runnerId: request.scope.runnerId,
                expectedRepoPath: request.scope.repoPath,
                overrides: validation.data,
              },
            }
          : { environment: request.environment };
      const result = await host.workspaceSaveSettingsSnapshot(
        { workspaces: { [workspaceId]: patch } },
        undefined,
        scope?.runnerId,
      );
      if (result.type === "runtime_impact_changed")
        throw new Error("Runtime settings changed. Review your settings before saving.");
      if (result.type === "partial")
        throw new Error(`The server saved part of the change. ${result.preferences.message}`);
    },
    onSettled: async (_, __, request) => {
      const workspaceId = "scope" in request ? request.scope.workspaceId : request.workspaceId;
      await Promise.all([
        client.invalidateQueries({ queryKey: workspaceQueryKeys.settingsSnapshot() }),
        client.invalidateQueries({ queryKey: workspaceQueryKeys.repoConfig(workspaceId) }),
        client.invalidateQueries({
          queryKey:
            "scope" in request
              ? sharedRepoFilesQueryKeys.review(request.scope)
              : sharedRepoFilesQueryKeys.all,
        }),
      ]);
    },
  });
}
