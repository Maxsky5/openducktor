import {
  type AgentModelDefault,
  type SharedScalarSettingName,
  type SharedSettingName,
  type SharedSettingTarget,
  type SharedSettingValue,
  type SharedSettingValues,
} from "@openducktor/contracts";
import { canonicalTargetBranch } from "@openducktor/frontend-core/lib/target-branch";

const SETTING_LABELS = {
  defaultTargetBranch: "Default target branch",
  branchPrefix: "Branch prefix",
  defaultModel: "Default model",
  namingModel: "Naming model",
  actions: "Actions",
  beforeWorktreeRemoval: "Before worktree removal script",
  worktreeCopyPaths: "Files copied to worktrees",
} satisfies Record<SharedScalarSettingName | "actions", string>;

const FIELD_LABELS = new Map<string, string>(Object.entries(SETTING_LABELS));

/** The name of a top-level field of the settings file that holds a setting, such as `Actions`. */
export const sharedFieldLabel = (field: string): string | null => FIELD_LABELS.get(field) ?? null;

/** The longest value text. A longer value ends with an ellipsis. */
const MAX_VALUE_LENGTH = 60;

const shortText = (text: string) => {
  const [line = ""] = text.trim().split("\n");
  return line.length > MAX_VALUE_LENGTH ? `${line.slice(0, MAX_VALUE_LENGTH - 1)}…` : line;
};

const listText = (items: readonly string[]) => (items.length === 0 ? "None" : items.join(", "));

/**
 * The names that the texts of a setting show in place of IDs: the label of a model, of a role, and
 * of a prompt, as the other settings show them.
 */
export type SharedSettingNames = {
  readonly model: (
    model: Pick<
      AgentModelDefault,
      "runtimeKind" | "runtimeProfileId" | "providerId" | "modelId" | "variant"
    >,
  ) => string;
  readonly role: (roleId: string) => string;
  readonly prompt: (key: string) => string;
};

const layerText = ({ enabled, text }: { enabled?: boolean | undefined; text: string }) =>
  enabled === false ? "Off" : shortText(text);

/** A one-line text of the value of a setting, such as `origin/main`, `None`, or `Claude · Opus 5.5`. */
export const sharedValueText = (
  target: SharedSettingTarget,
  value: SharedSettingValue,
  names: SharedSettingNames,
): string => {
  const texts = {
    defaultTargetBranch: canonicalTargetBranch,
    branchPrefix: (branchPrefix) => branchPrefix,
    environment: (value) => JSON.stringify(value),
    defaultModel: names.model,
    namingModel: names.model,
    agentDefaults: names.model,
    actions: (action) => action.name,
    beforeWorktreeRemoval: (commands) => shortText(listText(commands)),
    worktreeCopyPaths: (paths) => shortText(listText(paths)),
    promptOverrides: ({ enabled, template }) => layerText({ enabled, text: template }),
    promptAppends: layerText,
  } satisfies { [Name in SharedSettingName]: (value: SharedSettingValues[Name]) => string };
  // SAFETY: `value` is the value of `target.name`, the form that SharedSettingValues gives it.
  return (texts[target.name] as (value: SharedSettingValue) => string)(value);
};

/** The name of a setting, such as `Branch prefix`, `Action`, or `Model default · Builder`. */
export const sharedSettingLabel = (
  target: SharedSettingTarget,
  names: SharedSettingNames,
): string => {
  if (!("entry" in target)) return SETTING_LABELS[target.name];
  if (target.name === "environment") return `Environment · ${target.entry}`;
  if (target.name === "actions") return "Action";
  if (target.name === "agentDefaults") return `Model default · ${names.role(target.entry)}`;
  return `${target.name === "promptOverrides" ? "Prompt override" : "Prompt append"} · ${names.prompt(target.entry)}`;
};
