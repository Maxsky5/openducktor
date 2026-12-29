import {
  workspaceSettingsPatchSchema,
  type WorkspaceCheckoutPatch,
  type MachineEdits,
  type RepoAction,
  type RepoSharedSettingsReview,
  type SharedSettingSource,
  type SharedSettingTarget,
} from "@openducktor/contracts";
import { type MutationKey, useQueryClient } from "@tanstack/react-query";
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
    saved,
    value,
    setDraft,
    reset,
    overridden,
    changed: draft !== null,
    canSave: !overridden || draft !== null,
    /** Removes the list that the upgrade kept on this checkout. */
    remove:
      !overridden && runnerKeeps(review, { name })
        ? () => save({ local: { [name]: { type: "clear" } } }, reset)
        : null,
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

function sourceOf(
  review: RepoSharedSettingsReview,
  name: SharedSettingTarget["name"],
  entry?: string,
) {
  return review.sources.find(
    (row) => row.name === name && ("entry" in row ? row.entry === entry : entry === undefined),
  )?.source;
}

export function checkoutSource(...setting: Parameters<typeof sourceOf>) {
  const [review, name] = setting;
  if (review.blocked?.names.includes(name)) return "Blocked";
  return labels[sourceOf(...setting) ?? "default"];
}

/**
 * The edits of an action that the upgrade kept on this checkout, or null for any other action. It
 * moves among the kept actions, because the file, the server, and the runner order their own. A
 * null move has no action to pass.
 */
export function keptActionEdits(review: RepoSharedSettingsReview, id: string) {
  const { settings, trust, local, overrides } = review;
  const inFile = (entry: string) =>
    trust === "trusted" &&
    settings.state === "valid" &&
    settings.values.actions?.some((action) => action.id === entry);
  const kept = (local.actions ?? []).map(({ action }) => action.id);
  // An action of the file replaces a kept action with the same ID, so that one does not show.
  const shown = kept.filter((entry) => !inFile(entry));
  const place = shown.indexOf(id);
  if (place === -1) return null;
  const swap = (other: string | undefined): MachineEdits | null =>
    other === undefined
      ? null
      : {
          local: {
            actions: kept.map((entry) => (entry === id ? other : entry === other ? id : entry)),
          },
        };
  const overridden = overrides.actions?.some((action) => action.id === id);
  const remove: MachineEdits = {
    local: { actions: kept.filter((entry) => entry !== id) },
    ...(overridden && { actions: [{ type: "clear", id }] }),
  };
  return { up: swap(shown[place - 1]), down: swap(shown[place + 1]), remove };
}

/** The default action when it is an action that the runner keeps or changes, or null. */
export function runnerDefaultActionId({ effective, local, overrides }: RepoSharedSettingsReview) {
  const { defaultActionId } = effective.actions;
  const isDefault = ({ id }: { id: string }) => id === defaultActionId;
  const ofRunner =
    overrides.actions?.some(isDefault) || local.actions?.some(({ action }) => isDefault(action));
  return ofRunner ? defaultActionId : null;
}

/**
 * True when the value of a setting is one that only this checkout has. A workspace value without an
 * override can have the source `local` too, so the kept values decide.
 */
export function runnerKeeps(review: RepoSharedSettingsReview, target: SharedSettingTarget) {
  const source = sourceOf(review, target.name, "entry" in target ? target.entry : undefined);
  if (source !== "local") return source === "runner";
  if (target.name === "actions")
    return !!review.local.actions?.some(({ action }) => action.id === target.entry);
  return (
    (target.name === "beforeWorktreeRemoval" || target.name === "worktreeCopyPaths") &&
    !!review.local[target.name]?.length
  );
}

/** The actions that only this checkout has. */
export const runnerActionsOf = (review: RepoSharedSettingsReview): RepoAction[] =>
  review.effective.actions.items.filter(({ id }) =>
    runnerKeeps(review, { name: "actions", entry: id }),
  );

type WorkspaceSetting =
  | { scope: WorkspaceCheckoutRef; overrides: MachineEdits }
  | {
      scope: WorkspaceCheckoutRef;
      folders: Pick<WorkspaceCheckoutPatch, "repoPath" | "worktreeBasePath">;
    }
  | { workspaceId: string; environment: NonNullable<MachineEdits["environment"]> }
  | { workspaceId: string; defaultActionId: string };

function settingPatch(request: WorkspaceSetting) {
  if ("environment" in request) return { environment: request.environment };
  if ("defaultActionId" in request) return { defaultActionId: request.defaultActionId };
  const change = "folders" in request ? request.folders : { overrides: request.overrides };
  const { runnerId, repoPath } = request.scope;
  return { checkout: { ...change, runnerId, expectedRepoPath: repoPath } };
}

/** The edits of the values that a runner keeps. They change nothing that another edit reads. */
export const checkoutValuesMutationKey = [...checkoutMutationKey, "values"] as const;

export function useSaveWorkspaceSetting(mutationKey: MutationKey = checkoutMutationKey) {
  const client = useQueryClient();
  const host = useHostClient();
  return useSingleFlightMutation({
    mutationKey,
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
