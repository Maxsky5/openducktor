import {
  promptOverrideKey,
  ROLE_INSTRUCTIONS_PROMPT_ID,
  type PromptOwnerKind,
  type AgentPromptPlaceholder,
  type WorkflowDescriptor,
  type WorkflowIcon,
  type WorkflowOrigin,
} from "@openducktor/contracts";
import {
  BASE_PROMPT_PLACEHOLDERS,
  NAMING_PROMPT_PLACEHOLDERS,
  NAMING_PROMPT_TEMPLATES,
  workflowPromptTemplates,
  type CompiledWorkflowCatalog,
} from "@openducktor/workflows";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { workflowListLabel } from "../tasks/presentation/workflow-version-label";
import {
  scopedLatestWorkflows,
  scopedRoles,
  type WorkflowSettingsScope,
} from "./workflow-settings";
import { workflowCatalogQueryOptions } from "./workflows";

/** When an agent of a workflow gets a workflow prompt. */
type WorkflowPromptPurpose = WorkflowDescriptor["templates"][number]["purpose"];

/** A prompt in Settings, with the override key of its owner. */
export type SettingsPromptTemplate = Omit<WorkflowDescriptor["templates"][number], "purpose"> & {
  key: string;
  /** The owner of the prompt, for example "Builder", "Spec, Plan, Build", or "Naming". */
  ownerTitle: string;
  /** When the agent gets the prompt, in plain words, for example "First message to the Builder". */
  usage: string;
  ownerKind: PromptOwnerKind;
  /** What a change of the prompt applies to, such as "every task of Spec, Plan, Build". Null for a role. */
  appliesTo: string | null;
  /** An example of append instructions for the prompt. */
  appendExample: string;
  /** The placeholders that OpenDucktor supplies when it builds this prompt. */
  placeholders: readonly AgentPromptPlaceholder[];
};

/** The instructions of one agent role, which start each session of the role in every workflow. */
export type SettingsRolePrompt = SettingsPromptTemplate & { roleIcon: WorkflowIcon | undefined };

/** Prompts that the agent gets at the same moment, such as the rules of every session. */
export type SettingsPromptGroup = {
  id: string;
  title: string;
  description: string;
  templates: SettingsPromptTemplate[];
};

/** The prompts of one workflow, by when the agent gets them. A repository workflow has its origin. */
export type SettingsWorkflowPrompts = {
  id: string;
  title: string;
  origin?: WorkflowOrigin;
  groups: SettingsPromptGroup[];
};

/** An example of append instructions for a prompt that an agent gets. */
const AGENT_APPEND_EXAMPLE = "For example: Run the linter before you finish.";

/** A role of the catalog, for the role chips of workflow prompts. */
export type SettingsPromptRole = { id: string; label: string; icon: WorkflowIcon | undefined };

/** Role labels in a sentence, such as "the Builder agent" or "the Spec or Planner agent". */
const roleNames = (labels: readonly string[]): string => `the ${labels.join(" or ")} agent`;

/** When the agent gets a workflow prompt, from its purpose and its roles. */
const workflowPromptUsage = (purpose: WorkflowPromptPurpose, roles: readonly string[]): string => {
  switch (purpose) {
    case "system":
      return "Part of every session in this workflow";
    case "kickoff":
      return roles.length ? `First message to ${roleNames(roles)}` : "First message of a step";
    case "message":
      return roles.length
        ? `Sent to ${roleNames(roles)} during a session`
        : "Sent during a session";
    case "permission":
      return "Reply when a read-only agent tries to change files";
    case "goal":
      return "Instructions to write the goal of a step in Goal mode";
  }
};

/** The naming prompts, which OpenDucktor owns. The naming model of a workspace gets them. */
const namingPromptTemplates = (): SettingsPromptTemplate[] =>
  NAMING_PROMPT_TEMPLATES.map(({ output: _output, requiredPlaceholders, ...template }) => ({
    ...template,
    requiredPlaceholders: [...requiredPlaceholders],
    roleIds: [],
    ownerTitle: "Naming",
    ownerKind: "feature",
    appliesTo: "every name that the naming model writes",
    appendExample: "For example: Use at most four words.",
    usage: "Instructions to the naming model of the workspace",
    placeholders: NAMING_PROMPT_PLACEHOLDERS,
  }));

/** The groups of a workflow section, in the order of a session. */
const WORKFLOW_GROUPS: readonly {
  id: string;
  title: string;
  description: string;
  purposes: readonly WorkflowPromptPurpose[];
}[] = [
  {
    id: "rules",
    title: "Rules for every session",
    description: "Added to the system prompt of each session, after the role instructions.",
    purposes: ["system"],
  },
  {
    id: "messages",
    title: "Messages to agents",
    description: "Sent to an agent to start a step or to continue its work.",
    purposes: ["kickoff", "message"],
  },
  {
    id: "goals",
    title: "Goal mode",
    description: "Tells a model how to write the goal when you start a step in Goal mode.",
    purposes: ["goal"],
  },
  {
    id: "replies",
    title: "Replies to agents",
    description: "Sent back to an agent when OpenDucktor refuses one of its actions.",
    purposes: ["permission"],
  },
];

/**
 * The prompts of Settings in a scope: the instructions of each role of `scopedRoles`, the prompts of the
 * latest revision of each workflow of `scopedLatestWorkflows`, and the naming prompts. An override
 * applies to its owner role or workflow in every revision.
 */
export const workflowPromptSettings = (
  catalog: CompiledWorkflowCatalog,
  scope: WorkflowSettingsScope = {},
) => {
  const latestWorkflows = scopedLatestWorkflows(catalog, scope);
  const scopedRoleList = scopedRoles(catalog, latestWorkflows);
  const roles = scopedRoleList.map(({ role, label, definition }): SettingsPromptRole => ({
    id: role,
    label,
    icon: definition.icon,
  }));
  const roleLabels = new Map(roles.map(({ id, label }) => [id, label]));
  const roleTemplates = scopedRoleList.map(
    ({ role: id, label, definition: { icon, systemPrompt } }): SettingsRolePrompt => ({
      ...systemPrompt,
      ownerTitle: label,
      ownerKind: "role",
      appliesTo: null,
      appendExample: AGENT_APPEND_EXAMPLE,
      usage: `Start of every ${label} session, in every workflow`,
      roleIcon: icon,
      id: ROLE_INSTRUCTIONS_PROMPT_ID,
      key: promptOverrideKey({
        ownerKind: "role",
        ownerId: id,
        promptId: ROLE_INSTRUCTIONS_PROMPT_ID,
      }),
      roleIds: [id],
      placeholders: BASE_PROMPT_PLACEHOLDERS,
    }),
  );
  const workflowSections = latestWorkflows.map((workflow): SettingsWorkflowPrompts => {
    const title = workflowListLabel(workflow);
    const templates = workflowPromptTemplates(workflow).map(({ purpose, ...template }) => {
      const key = promptOverrideKey({
        ownerKind: "workflow",
        ownerId: workflow.reference.id,
        promptId: template.id,
      });
      const setting: SettingsPromptTemplate = {
        ...template,
        ownerTitle: title,
        ownerKind: "workflow",
        appliesTo: `every task of ${title}`,
        appendExample: AGENT_APPEND_EXAMPLE,
        usage: workflowPromptUsage(
          purpose,
          template.roleIds.map((role) => roleLabels.get(role) ?? role),
        ),
        key,
        placeholders: workflow.prompts.placeholdersOf(key),
      };
      return { purpose, setting };
    });
    return {
      id: workflow.reference.id,
      title,
      ...(workflow.origin && { origin: workflow.origin }),
      groups: WORKFLOW_GROUPS.map(({ purposes, ...group }) => ({
        ...group,
        templates: templates
          .filter(({ purpose }) => purposes.includes(purpose))
          .map(({ setting }) => setting),
      })).filter(({ templates: groupTemplates }) => groupTemplates.length > 0),
    };
  });
  const namingTemplates = namingPromptTemplates();
  const templates: SettingsPromptTemplate[] = [
    ...roleTemplates,
    ...workflowSections.flatMap(({ groups }) => groups.flatMap((group) => group.templates)),
    ...namingTemplates,
  ];
  return { roles, roleTemplates, workflows: workflowSections, namingTemplates, templates };
};
export type WorkflowPromptSettings = ReturnType<typeof workflowPromptSettings>;
export const useWorkflowPromptSettings = ({ workspaceId }: WorkflowSettingsScope = {}) => {
  const select = useCallback(
    (catalog: CompiledWorkflowCatalog) => workflowPromptSettings(catalog, { workspaceId }),
    [workspaceId],
  );
  return useQuery({ ...workflowCatalogQueryOptions(), select });
};
