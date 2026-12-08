import { parsePromptOverrideKey, type SharedMapSettingName } from "@openducktor/contracts";
import { workflowPromptTemplates } from "@openducktor/workflows";
import type { WorkflowSettingsSource } from "./workflow-settings";

/**
 * A keyed setting in words for a message, with the labels that Settings shows, such as
 * `the append of prompt "Kickoff" of workflow "Designer QA flow"`. A missing owner keeps its ID.
 */
export const settingEntryText = (
  name: SharedMapSettingName,
  entry: string,
  source: WorkflowSettingsSource,
): string => {
  const roleLabel = (id: string) => source.roles.find((role) => role.id === id)?.label ?? id;
  if (name === "agentDefaults") return `the model of role "${roleLabel(entry)}"`;
  const change = name === "promptOverrides" ? "override" : "append";
  const target = parsePromptOverrideKey(entry);
  if (!target) return `the prompt ${change} "${entry}"`;
  if (target.ownerKind === "role")
    return `the ${change} of the instructions of role "${roleLabel(target.ownerId)}"`;
  const workflow = source.latest.find(({ definition }) => definition.id === target.ownerId);
  const prompt =
    (workflow && workflowPromptTemplates(workflow).find(({ id }) => id === target.promptId))
      ?.label ?? target.promptId;
  if (target.ownerKind === "feature") return `the ${change} of prompt "${prompt}"`;
  return `the ${change} of prompt "${prompt}" of workflow "${workflow?.definition.label ?? target.ownerId}"`;
};
