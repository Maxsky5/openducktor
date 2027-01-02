import {
  workspaceSettingsPatchSchema,
  type WorkspaceCheckoutPatch,
  type WorkspaceSettingsPatch,
  type MachineEdits,
  type RepoAction,
  type RepoSharedSettingsReview,
  type SharedSettingSource,
  type SharedSettingTarget,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { type MutationKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useHostClient } from "../connection/client-connection-react";
import { useSingleFlightMutation } from "../lib/use-single-flight";
import type { WorkspaceCheckoutRef } from "../workspaces/workspace-runner";
import { checkoutMutationKey, checkoutSetupError } from "../workspaces/checkout-setup";
import { sharedRepoFilesQueryKeys } from "./shared-repo-files";
import {
  repoConfigQueryOptions,
  repoConfigQueryOptionsOrSkip,
  workspaceQueryKeys,
  writeWorkspaceListToQuery,
} from "./workspace";

const labels = {
  default: "OpenDucktor default",
  local: "Workspace default",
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

const entryOf = (target: SharedSettingTarget) => ("entry" in target ? target.entry : undefined);

function sourceOf(review: RepoSharedSettingsReview, target: SharedSettingTarget) {
  return review.sources.find(
    (row) =>
      row.name === target.name && ("entry" in row ? row.entry : undefined) === entryOf(target),
  )?.source;
}

/** The label of a value that only this runner has, or undefined for a value of the workspace. */
export const runnerValueLabel = (review: RepoSharedSettingsReview, target: SharedSettingTarget) =>
  runnerKeeps(review, target) ? labels.runner : undefined;

export function checkoutSource(review: RepoSharedSettingsReview, target: SharedSettingTarget) {
  if (review.blocked?.names.includes(target.name)) return "Blocked";
  return runnerValueLabel(review, target) ?? labels[sourceOf(review, target) ?? "default"];
}

/** True when the shared file has the action, also while the user did not trust the file yet. */
const isFileAction = ({ settings }: RepoSharedSettingsReview, id: string) =>
  settings.state === "valid" && !!settings.values.actions?.some((action) => action.id === id);

/**
 * The edits of an action that the upgrade kept on this checkout, or null for any other action. It
 * moves among the kept actions, because the file, the server, and the runner order their own. A
 * null move has no action to pass.
 */
export function keptActionEdits(review: RepoSharedSettingsReview, id: string) {
  const { trust, local, overrides } = review;
  const kept = (local.actions ?? []).map(({ action }) => action.id);
  // An action of a trusted file replaces a kept action with the same ID, so that one does not show.
  const shown = kept.filter((entry) => trust !== "trusted" || !isFileAction(review, entry));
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
  const source = sourceOf(review, target);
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

/**
 * The review of a runner, or undefined until the actions of its workspace are read too. The review
 * and those actions together decide the edits of each action, so a view shows both at once.
 */
export function useReviewWithWorkspaceActions(
  review: RepoSharedSettingsReview | undefined,
  workspaceId: string | null,
) {
  const workspace = useQuery(repoConfigQueryOptionsOrSkip(workspaceId, null));
  return workspaceId !== null && workspace.isPending ? undefined : review;
}

/**
 * The edits of an action that change more than its runner. The default action belongs to the
 * workspace, so an action that only this runner has moves there when it becomes the default. It then
 * also works on a runner that the user links later.
 */
export function useWorkspaceActionEdits(
  review: RepoSharedSettingsReview,
  { checkouts }: Pick<WorkspaceRecord, "checkouts">,
  edit: EditWorkspaceSetting,
) {
  const { workspaceId } = review;
  const workspace = useQuery(repoConfigQueryOptions(workspaceId, null));
  const items = workspace.data?.actions.items;
  const isRunnerOnly = ({ id }: RepoAction) =>
    !!items && !items.some((action) => action.id === id) && !isFileAction(review, id);
  const move = (action: RepoAction, asDefault: boolean, done?: () => void) =>
    edit({ workspaceId, move: { review, action, asDefault } }, done);
  const setDefault = (action: RepoAction, done?: () => void) => {
    if (isRunnerOnly(action)) move(action, true, done);
    else edit({ workspaceId, defaultActionId: action.id }, done);
  };
  return {
    error: workspace.error?.message,
    /** Null without the actions of the workspace, such as after a failed read. */
    setDefault: items ? setDefault : null,
    /** True when another runner does not have the action. Only then call `giveToAllRunners`. */
    canGiveToAllRunners: (action: RepoAction) => checkouts.length > 1 && isRunnerOnly(action),
    giveToAllRunners: (action: RepoAction, done?: () => void) => move(action, false, done),
  };
}

/** The workspace actions with `action` at the place that it has in the actions of the runner. */
const withRunnerAction = (
  items: readonly RepoAction[],
  action: RepoAction,
  runnerItems: readonly RepoAction[],
): RepoAction[] => {
  const others = items.filter(({ id }) => id !== action.id);
  const place = runnerItems.findIndex(({ id }) => id === action.id);
  const following = new Set(runnerItems.slice(place + 1).map(({ id }) => id));
  const next = others.findIndex(({ id }) => following.has(id));
  return others.toSpliced(next === -1 ? others.length : next, 0, action);
};

type RunnerActionMove = {
  review: RepoSharedSettingsReview;
  action: RepoAction;
  asDefault: boolean;
};

/**
 * Moves an action of a runner to the workspace with the same ID, so a default that names it stays
 * valid. One save with both parts commits the runner first, and a failure would lose the action. So
 * the workspace gets the action in its own save.
 */
async function moveActionToWorkspace(
  host: HostClient,
  save: (patch: WorkspaceSettingsPatch) => Promise<void>,
  { review, action, asDefault }: RunnerActionMove,
) {
  const { items, defaultActionId } = review.effective.actions;
  const snapshot = await host.workspaceGetSettingsSnapshot(review.runnerId);
  const current = snapshot.workspaces[review.workspaceId]?.actions;
  if (!current) throw new Error("The workspace is no longer open. Reopen it and try again.");
  await save({
    actions: {
      items: withRunnerAction(current.items, action, items),
      // The workspace actions come first, so the runner could get another default without a choice.
      defaultActionId: asDefault ? action.id : (current.defaultActionId ?? defaultActionId),
    },
  });
  const overrides = keptActionEdits(review, action.id)?.remove ?? {
    actions: [{ type: "clear" as const, id: action.id }],
  };
  try {
    await save(settingPatch({ scope: review, overrides }));
  } catch (cause) {
    throw new Error(
      `The workspace has "${action.name}" now, but this runner also keeps its own copy. Delete or reset the copy. ${checkoutSetupError(cause)}`,
      { cause },
    );
  }
}

type WorkspaceSetting =
  | { workspaceId: string; move: RunnerActionMove }
  | { scope: WorkspaceCheckoutRef; overrides: MachineEdits }
  | {
      scope: WorkspaceCheckoutRef;
      folders: Pick<WorkspaceCheckoutPatch, "repoPath" | "worktreeBasePath">;
    }
  | { workspaceId: string; environment: NonNullable<MachineEdits["environment"]> }
  | { workspaceId: string; defaultActionId: string };

/** Saves one setting of a workspace, then calls `done` when the save succeeds. */
export type EditWorkspaceSetting = (request: WorkspaceSetting, done?: () => void) => void;

function settingPatch(request: Exclude<WorkspaceSetting, { move: RunnerActionMove }>) {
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
      const { workspaceId } = "scope" in request ? request.scope : request;
      const save = async (patch: WorkspaceSettingsPatch) => {
        const validation = workspaceSettingsPatchSchema.safeParse(patch);
        if (!validation.success)
          throw new Error(validation.error.issues.map((issue) => issue.message).join(" "));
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
      };
      if ("move" in request) await moveActionToWorkspace(host, save, request.move);
      else await save(settingPatch(request));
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
