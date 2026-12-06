import type { RepoAction, RepoActions } from "./config-schemas";

/** The list with `value` for the action `id`, in the place of the old action, or without it. */
export const withListAction = (
  items: readonly RepoAction[],
  id: string,
  value: RepoAction | undefined,
): RepoAction[] => {
  if (value === undefined) return items.filter((item) => item.id !== id);
  return items.some((item) => item.id === id)
    ? items.map((item) => (item.id === id ? value : item))
    : [...items, value];
};

/**
 * The local actions with `value` for the action `id`, or without it when `value` is undefined. A
 * new action goes to the end. The default is a local choice that can name any action, so an edit
 * keeps it. Only the delete of the default action clears it.
 */
export const withLocalAction = (
  actions: RepoActions,
  id: string,
  value: RepoAction | undefined,
): RepoActions => ({
  items: withListAction(actions.items, id, value),
  defaultActionId:
    value === undefined && actions.defaultActionId === id ? null : actions.defaultActionId,
});

/** The default action of a list: the chosen action when the list has it, else the first action. */
export const effectiveDefaultActionId = (
  items: readonly RepoAction[],
  chosenId: string | null,
): string | null =>
  chosenId !== null && items.some(({ id }) => id === chosenId) ? chosenId : (items[0]?.id ?? null);

/**
 * The actions that apply: the repository actions in file order, then the local actions that the
 * repository does not have, in local order. A local action with the ID of a repository action
 * replaces it only when `usesLocal` names its ID. The default follows `effectiveDefaultActionId`.
 */
export const effectiveRepoActions = (
  local: RepoActions,
  repository: readonly RepoAction[],
  usesLocal: (id: string) => boolean,
): RepoActions => {
  const localById = new Map(local.items.map((action) => [action.id, action]));
  const repositoryIds = new Set(repository.map(({ id }) => id));
  const items = [
    ...repository.map((action) => (usesLocal(action.id) && localById.get(action.id)) || action),
    ...local.items.filter(({ id }) => !repositoryIds.has(id)),
  ];
  return { items, defaultActionId: effectiveDefaultActionId(items, local.defaultActionId) };
};
