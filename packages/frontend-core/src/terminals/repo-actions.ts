import {
  effectiveDefaultActionId,
  type EffectiveRepoConfig,
  type RepoAction,
  type RepoActions,
} from "@openducktor/contracts";

/** The repository actions that a client offers: the default action first, then the others. */
export type SplitRepoActions =
  | { kind: "empty" }
  | { kind: "ready"; defaultAction: RepoAction; otherActions: RepoAction[] };

export const splitRepoActions = ({ items, defaultActionId }: RepoActions): SplitRepoActions => {
  const defaultId = effectiveDefaultActionId(items, defaultActionId);
  const defaultAction = items.find((action) => action.id === defaultId);
  if (!defaultAction) return { kind: "empty" };
  return {
    kind: "ready",
    defaultAction,
    otherActions: items.filter((action) => action.id !== defaultAction.id),
  };
};

/** The repository actions that a client offers, or the problem that blocks them. */
export type RepoActionsState =
  | {
      readonly kind: "blocked";
      /** What is wrong with the shared settings file, then what the user can do. */
      readonly problem: string;
    }
  | { readonly kind: "ready"; readonly actions: RepoActions };

/**
 * The repository actions of an effective config. A broken shared settings file blocks them: the
 * config keeps the local actions, but the host refuses to run them.
 */
export const repoActionsOf = (config: EffectiveRepoConfig): RepoActionsState => {
  const blocked = config.blockedSharedSettings;
  if (blocked?.names.includes("actions"))
    return {
      kind: "blocked",
      problem: `${blocked.problem.message} ${blocked.problem.nextAction}`,
    };
  return { kind: "ready", actions: config.actions };
};
