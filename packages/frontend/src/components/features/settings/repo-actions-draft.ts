import {
  type RepoAction,
  type RepoActions,
  repoActionCommandLines,
  withLocalAction,
} from "@openducktor/contracts";

/** The action fields that the user edits. The draft keeps the id. */
export type RepoActionFields = Omit<RepoAction, "id">;

export type RepoActionFieldErrors = {
  name?: string;
  command?: string;
};

export const NEW_REPO_ACTION_FIELDS: RepoActionFields = {
  icon: "play",
  name: "",
  command: "",
  runOnWorktreeCreate: false,
  waitBeforeAgentStart: false,
};

export const validateRepoActionFields = (fields: RepoActionFields): RepoActionFieldErrors => {
  const errors: RepoActionFieldErrors = {};
  if (!fields.name.trim()) {
    errors.name = "Enter an action name.";
  }
  if (!fields.command.trim()) {
    errors.command = "Enter a command.";
  } else if (repoActionCommandLines(fields.command).length === 0) {
    errors.command = "Add a command line. Lines that start with # are comments.";
  }
  return errors;
};

export const createRepoAction = (fields: RepoActionFields): RepoAction => ({
  ...fields,
  id: crypto.randomUUID(),
});

/** A new action goes to the end. The default action does not change. */
export const addRepoAction = (actions: RepoActions, action: RepoAction): RepoActions =>
  withLocalAction(actions, action.id, action);

export const updateRepoAction = (
  actions: RepoActions,
  actionId: string,
  fields: RepoActionFields,
): RepoActions => withLocalAction(actions, actionId, { ...fields, id: actionId });

/** The delete of the default action clears the choice, so the first action becomes the default. */
export const deleteRepoAction = (actions: RepoActions, actionId: string): RepoActions =>
  withLocalAction(actions, actionId, undefined);

export const moveRepoAction = (
  actions: RepoActions,
  actionId: string,
  direction: "up" | "down",
): RepoActions => {
  const index = actions.items.findIndex((item) => item.id === actionId);
  const targetIndex = direction === "up" ? index - 1 : index + 1;
  const item = actions.items[index];
  const target = actions.items[targetIndex];
  if (!item || !target) {
    return actions;
  }
  const items = [...actions.items];
  items[index] = target;
  items[targetIndex] = item;
  return { ...actions, items };
};

export const setDefaultRepoAction = (actions: RepoActions, actionId: string): RepoActions => ({
  ...actions,
  defaultActionId: actionId,
});
