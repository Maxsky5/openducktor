import {
  workspaceSettingsPatchSchema,
  type WorkspaceCheckoutPatch,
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
import { workspaceQueryKeys, writeWorkspaceListToQuery } from "./workspace";

const labels = {
  default: "OpenDucktor default",
  local: "Original folder",
  local_override: "Workspace default",
  shared: "Shared file",
  server: "Workspace default",
  runner: "This runner",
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

type WorkspaceSetting =
  | { scope: WorkspaceCheckoutRef; overrides: MachineEdits }
  | {
      scope: WorkspaceCheckoutRef;
      folders: Pick<WorkspaceCheckoutPatch, "repoPath" | "worktreeBasePath">;
    }
  | { workspaceId: string; environment: NonNullable<MachineEdits["environment"]> };

function settingPatch(request: WorkspaceSetting) {
  if ("environment" in request) return { environment: request.environment };
  const change = "folders" in request ? request.folders : { overrides: request.overrides };
  const { runnerId, repoPath } = request.scope;
  return { checkout: { ...change, runnerId, expectedRepoPath: repoPath } };
}

export function useSaveWorkspaceSetting() {
  const client = useQueryClient();
  const host = useHostClient();
  return useSingleFlightMutation({
    mutationKey: checkoutMutationKey,
    mutationFn: async (request: WorkspaceSetting) => {
      const validation = workspaceSettingsPatchSchema.safeParse(settingPatch(request));
      if (!validation.success)
        throw new Error(validation.error.issues.map((issue) => issue.message).join(" "));
      const { workspaceId } = "scope" in request ? request.scope : request;
      const result = await host.workspaceSaveSettingsSnapshot(
        { workspaces: { [workspaceId]: validation.data } },
        undefined,
        validation.data.checkout?.runnerId,
      );
      if (result.type === "runtime_impact_changed")
        throw new Error("Runtime settings changed. Review your settings before saving.");
      if ("folders" in request) writeWorkspaceListToQuery(client, result.workspaces);
      if (result.type === "partial")
        throw new Error(`The server saved part of the change. ${result.preferences.message}`);
    },
    onSettled: async (_, __, request) => {
      const workspaceId = "scope" in request ? request.scope.workspaceId : request.workspaceId;
      await Promise.all([
        "folders" in request &&
          client.invalidateQueries({ queryKey: workspaceQueryKeys.catalog() }),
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
