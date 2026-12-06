import {
  type EditWorkflowPromptInput,
  WORKFLOW_MESSAGE_PROMPT_PREFIX,
  workflowPromptSchema,
  type WorkflowDocument,
  type WorkflowPrompt,
  type WorkflowPromptEditSummary,
  type WorkflowProblemPath,
} from "@openducktor/contracts";
import { builtinWorkflowDocument } from "../library/documents";
import { elementKey, renameWorkflowElement } from "../library/references";
import { BASE_PROMPT_IDS } from "../task-workflow/task-prompts";
import {
  addMessagePrompt,
  addPrompt,
  deleteElement,
  updatePrompt,
  withOptional,
} from "./document-edits";
import { elementIds } from "./document-elements";
import {
  rejectEdit,
  requireFreeId,
  requireKnownId,
  requireValidElement,
  runDraftEdit,
  withFields,
  type WorkflowDraftEditOutcome,
} from "./draft-edit-batch";
import { type CreatedWithId, withRequestedId } from "./list-batch";

/** The input of `odt_edit_workflow_prompt`, without the workflow ID. */
export type WorkflowPromptEdit = Omit<EditWorkflowPromptInput, "workflowId">;

const BUILTIN_PROMPTS: ReadonlyMap<string, WorkflowPrompt> = new Map(
  builtinWorkflowDocument().prompts.map((prompt) => [prompt.id, prompt]),
);

/** The fields that each operation does not take. */
const UNUSED_FIELDS = {
  add: ["newPromptId", "replace"],
  update: [],
  remove: [
    "newPromptId",
    "label",
    "description",
    "purpose",
    "requiredPlaceholders",
    "template",
    "replace",
  ],
} as const satisfies Record<WorkflowPromptEdit["operation"], readonly (keyof WorkflowPromptEdit)[]>;

/** The ID rule of the editor: a base prompt ID, or a message prompt ID. */
const requirePromptIdForm = (id: string, path: WorkflowProblemPath): void => {
  if (!BASE_PROMPT_IDS.has(id) && !id.startsWith(WORKFLOW_MESSAGE_PROMPT_PREFIX))
    rejectEdit(
      path,
      `The prompt ID "${id}" is not a base prompt ID and does not start with "${WORKFLOW_MESSAGE_PROMPT_PREFIX}". Use an ID such as "${WORKFLOW_MESSAGE_PROMPT_PREFIX}review".`,
    );
};

const requireBasePlaceholdersKept = (edit: WorkflowPromptEdit, id: string): void => {
  if (BASE_PROMPT_IDS.has(id) && edit.requiredPlaceholders !== undefined)
    rejectEdit(
      ["requiredPlaceholders"],
      `The base prompt "${id}" keeps its built-in required placeholders. Remove requiredPlaceholders.`,
    );
};

/** The template after one exact replacement. The text must be in the template exactly once. */
const replacedTemplate = (
  template: string,
  { find, with: replacement }: NonNullable<WorkflowPromptEdit["replace"]>,
): string => {
  const first = template.indexOf(find);
  if (first < 0)
    return rejectEdit(
      ["replace", "find"],
      "The template does not hold this text. Read the prompt with odt_read_workflow_prompt, and copy the exact text.",
    );
  const count = template.split(find).length - 1;
  if (count > 1)
    return rejectEdit(
      ["replace", "find"],
      `The template holds this text ${count} times. Add the text around it so it matches once, or send the full template.`,
    );
  return `${template.slice(0, first)}${replacement}${template.slice(first + find.length)}`;
};

/** The prompt with the label, description, purpose, required placeholders, and template. */
const withPromptFields = (prompt: WorkflowPrompt, edit: WorkflowPromptEdit): WorkflowPrompt => {
  const { label, description, purpose, requiredPlaceholders, template } = edit;
  const next = withFields(prompt, { label, description, purpose, template });
  // The editor stores no empty list of required placeholders.
  return requiredPlaceholders === undefined
    ? next
    : withOptional(
        next,
        "requiredPlaceholders",
        requiredPlaceholders === null || requiredPlaceholders.length === 0
          ? undefined
          : requiredPlaceholders,
      );
};

/** Adds a base prompt from the built-in workflow, or a message prompt, as the editor does. */
const addWorkflowPrompt = (document: WorkflowDocument, edit: WorkflowPromptEdit): CreatedWithId => {
  const ids = elementIds(document, "prompt");
  const { promptId, label } = edit;
  if (promptId !== undefined) {
    requirePromptIdForm(promptId, ["promptId"]);
    requireFreeId(ids, promptId, ["promptId"], "prompt");
    const builtin = BUILTIN_PROMPTS.get(promptId);
    if (builtin) {
      requireBasePlaceholdersKept(edit, promptId);
      return { document: addPrompt(document, structuredClone(builtin)).document, id: promptId };
    }
  }
  if (label === undefined)
    return rejectEdit(["label"], "A new message prompt needs a label. Give its name in label.");
  return withRequestedId(addMessagePrompt(document, label), "prompt", promptId);
};

/** The new prompt ID of an update, after the checks of the editor ID field. */
const renamedPromptId = (
  document: WorkflowDocument,
  id: string,
  next: string | undefined,
): string | undefined => {
  if (next === undefined || next === id) return undefined;
  if (BASE_PROMPT_IDS.has(id))
    return rejectEdit(
      ["newPromptId"],
      `Every workflow uses the base prompt ID "${id}", so it stays. Remove newPromptId.`,
    );
  requirePromptIdForm(next, ["newPromptId"]);
  requireFreeId(elementIds(document, "prompt"), next, ["newPromptId"], "prompt");
  return next;
};

export const promptSummary = ({ template: _template, ...summary }: WorkflowPrompt) => summary;

const promptOf = (document: WorkflowDocument, id: string): WorkflowPrompt =>
  document.prompts.find((prompt) => prompt.id === id)!;

const checkedPrompt = (document: WorkflowDocument, id: string): WorkflowDocument => {
  requireValidElement(workflowPromptSchema, promptOf(document, id), [], `prompt "${id}"`);
  return document;
};

/**
 * Adds, updates, or removes one prompt with the editor rules. A base prompt keeps its ID and its
 * required placeholders, and a renamed message prompt keeps every launch action that uses it.
 */
export const editWorkflowPrompt = (
  document: WorkflowDocument,
  edit: WorkflowPromptEdit,
): WorkflowDraftEditOutcome<WorkflowPromptEditSummary> =>
  runDraftEdit(() => {
    for (const field of UNUSED_FIELDS[edit.operation])
      if (edit[field] !== undefined)
        rejectEdit(
          [field],
          `The ${edit.operation} operation does not take ${field}. Remove ${field}.`,
        );
    if (edit.operation === "add") {
      const created = addWorkflowPrompt(document, edit);
      const next = updatePrompt(created.document, created.id, (prompt) =>
        withPromptFields(prompt, edit),
      );
      return {
        document: checkedPrompt(next, created.id),
        summary: {
          outcome: "added",
          promptId: created.id,
          prompt: promptSummary(promptOf(next, created.id)),
        },
      };
    }
    const { promptId } = edit;
    if (promptId === undefined)
      return rejectEdit(
        ["promptId"],
        `The ${edit.operation} operation needs promptId. Give the ID of a prompt of the workflow.`,
      );
    requireKnownId(elementIds(document, "prompt"), promptId, ["promptId"], "prompt");
    if (edit.operation === "remove")
      return {
        document: deleteElement(document, elementKey("prompt", promptId)),
        summary: { outcome: "removed", promptId },
      };
    if (edit.template !== undefined && edit.replace !== undefined)
      rejectEdit(
        ["replace"],
        "Give template to send the full text, or replace to change one part, not both.",
      );
    const changes = [
      edit.newPromptId,
      edit.label,
      edit.description,
      edit.purpose,
      edit.requiredPlaceholders,
      edit.template,
      edit.replace,
    ];
    if (changes.every((change) => change === undefined))
      rejectEdit(
        ["operation"],
        "The update changes nothing. Give at least one of newPromptId, label, description, purpose, requiredPlaceholders, template, or replace.",
      );
    requireBasePlaceholdersKept(edit, promptId);
    const { replace } = edit;
    const edited = updatePrompt(document, promptId, (prompt) => {
      const withText =
        replace === undefined
          ? prompt
          : { ...prompt, template: replacedTemplate(prompt.template, replace) };
      return withPromptFields(withText, edit);
    });
    const nextId = renamedPromptId(edited, promptId, edit.newPromptId);
    const next =
      nextId === undefined ? edited : renameWorkflowElement(edited, "prompt", promptId, nextId);
    const id = nextId ?? promptId;
    const summary = withOptional<WorkflowPromptEditSummary, "previousPromptId">(
      { outcome: "updated", promptId: id, prompt: promptSummary(promptOf(next, id)) },
      "previousPromptId",
      nextId === undefined ? undefined : promptId,
    );
    return { document: checkedPrompt(next, id), summary };
  });
