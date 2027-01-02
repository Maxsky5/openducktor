import { type ModelDefaultUse, modelRefKey, type RunnerId } from "@openducktor/contracts";
import type { TurnOffEdit } from "@openducktor/core";
import { listLabels } from "../lib/list-labels";
import {
  type ModelDefaultRow,
  type ModelProblem,
  type ModelRole,
  modelSlotLabel,
} from "./model-defaults";
import type { ModelException, ModelListFilters, ModelListGroup, ModelListRow } from "./model-list";
import type { UnconfirmedModelUpdate } from "./use-model-settings-edits";

type RunnerNames = {
  /** The runner of the view, or null for all runners. */
  runnerId: RunnerId | null;
  runnerName: (runnerId: RunnerId) => string;
};

/** The name of a group: the runtime, and its provider when the runtime has several. */
export const modelGroupLabel = (
  group: ModelListGroup,
  groups: readonly ModelListGroup[],
): string => {
  const { providerName, runtimeKind, runtimeLabel } = group;
  const isOnly = groups.filter((entry) => entry.runtimeKind === runtimeKind).length === 1;
  if (isOnly) return runtimeLabel;
  // A provider such as "OpenCode Go" names its runtime itself.
  return providerName.startsWith(runtimeLabel) ? providerName : `${runtimeLabel} · ${providerName}`;
};

export const modelExceptionText = ({
  enabled,
  favorite,
}: Pick<ModelException, "enabled" | "favorite">): string =>
  [
    ...(enabled === undefined ? [] : [enabled ? "On" : "Off"]),
    ...(favorite === undefined ? [] : [favorite ? "Favorite" : "Not a favorite"]),
  ].join(" · ");

/** Where the model of a default comes from, or null when the level sets it for all runners. */
export const modelDefaultSource = (
  { own, effective, slot, isInherited }: ModelDefaultRow,
  runnerId: RunnerId | null,
): string | null => {
  if (slot.kind === "role" && isInherited) return "Uses the default model";
  if (runnerId === null || !effective) return null;
  return own ? "Exception" : "Same as all runners";
};

/** One short line under a default that does not work. Null without a problem. */
export const modelDefaultProblem = ({ problem }: Pick<ModelDefaultRow, "problem">) =>
  problem && MODEL_PROBLEM_TEXT[problem];

export const MODEL_PROBLEM_TEXT = {
  off: "This model is off.",
  missing: "This model is not available.",
} as const satisfies Record<ModelProblem, string>;

/** The line of the roles that have no row of their own. */
export const ROLES_TEXT = { all: "Roles", some: "Other roles", model: "Same as default model" };

export const NAMING_MODEL_DETAIL = "Names chats and branches.";
/** The detail for No project, which has no branches. */
export const NAMING_MODEL_SESSIONS_DETAIL = "Names sessions.";

export const MODELS_UNSUPPORTED_TEXT = "Update OpenDucktor on the host to manage its models here.";

/** How many of the shown models of a provider are on. */
export const modelGroupCount = (rows: readonly ModelListRow[]): string =>
  `${rows.filter((row) => row.enabled).length} of ${rows.length} on`;

/** Why the filters leave no model. */
export const modelListEmptyText = (
  { search, status }: ModelListFilters,
  runnerId: RunnerId | null,
): string => {
  if (search.trim()) return `No models match “${search.trim()}”.`;
  switch (status) {
    case "enabled":
      return "Every model is off.";
    case "disabled":
      return "Every model is on.";
    case "favorites":
      return "No favorites yet. Select the star of a model to add it.";
    case "exceptions":
      return runnerId === null
        ? "No runner has an exception for a model."
        : "This runner has no exception for a model.";
    case "all":
      return "No models.";
  }
};

export const onlyOnText = (
  runnerIds: readonly RunnerId[],
  runnerName: RunnerNames["runnerName"],
): string => `Only on ${listLabels(runnerIds.map(runnerName))}`;

/** Which runners have a model, when some of them do not. */
export const modelRowDetails = (
  { isUnlisted, onlyOn }: Pick<ModelListRow, "isUnlisted" | "onlyOn">,
  runnerName: RunnerNames["runnerName"],
): string[] => [
  ...(isUnlisted ? ["Not available"] : []),
  ...(onlyOn ? [onlyOnText(onlyOn, runnerName)] : []),
];

/** Names a default, with the repository or the other runner that saves it. */
export const modelDefaultUseLabel = (
  { owner, slot }: Pick<ModelDefaultUse, "owner" | "slot">,
  { roles, runnerId, runnerName }: RunnerNames & { roles: readonly ModelRole[] },
): string => {
  const label = modelSlotLabel(slot, roles);
  if (owner.type === "repository") return `${owner.workspaceName}: ${label}`;
  return owner.runnerId === null || owner.runnerId === runnerId
    ? label
    : `${label} on ${runnerName(owner.runnerId)}`;
};

const modelEditTitle = (
  edit: TurnOffEdit,
  rows: readonly ModelListRow[],
  runnerName: RunnerNames["runnerName"],
): string => {
  if (edit.type === "reset") return `Reset all exceptions of ${runnerName(edit.runnerId)}?`;
  const [only] = edit.models;
  const key = only && edit.models.length === 1 ? modelRefKey(only) : null;
  const subject = key
    ? (rows.find((row) => row.key === key)?.name ?? only?.modelId)
    : `${edit.models.length} models`;
  return `Turn off ${subject}${edit.runnerId === null ? "" : ` on ${runnerName(edit.runnerId)}`}?`;
};

/** The question to the user before an edit breaks defaults. */
export type ModelEditQuestion = {
  isReset: boolean;
  title: string;
  /** The button that confirms the edit. */
  action: string;
  /** The defaults that break. */
  uses: string[];
  /** The repositories whose defaults the host could not read, with the reason. */
  failures: string[];
};

/** What happens to the defaults that an edit breaks. Their names follow it. */
export const modelUsesWarning = ({ length }: readonly string[]): string =>
  length === 1
    ? "This default will not work until you select another model for it."
    : "These defaults will not work until you select another model for them.";

export const modelEditQuestion = (
  { update: { edit }, impact }: UnconfirmedModelUpdate,
  rows: readonly ModelListRow[],
  names: { roles: readonly ModelRole[] } & Pick<RunnerNames, "runnerName">,
): ModelEditQuestion => ({
  isReset: edit.type === "reset",
  title: modelEditTitle(edit, rows, names.runnerName),
  action: edit.type === "reset" ? "Reset all" : "Turn off",
  // Two checkouts of a repository can set the same default to two models.
  uses: [
    ...new Set(
      impact.uses.map((use) => modelDefaultUseLabel(use, { ...names, runnerId: edit.runnerId })),
    ),
  ],
  failures: impact.failures.map(
    ({ workspaceName, runnerId, message }) =>
      `${workspaceName}${runnerId === null ? "" : ` on ${names.runnerName(runnerId)}`}: ${message}`,
  ),
});
