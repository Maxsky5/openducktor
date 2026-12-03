import {
  workflowDocumentSchema,
  type WorkflowComparisonPart,
  type WorkflowDocument,
  type WorkflowDraftEditSummary,
  type WorkflowProblemPath,
} from "@openducktor/contracts";
import type { z } from "zod";
import type { WorkflowCheckContext } from "../library/checks";
import {
  elementKey,
  type RenameableElementKind,
  renameWorkflowElement,
  verdictKey,
  type WorkflowElementKey,
} from "../library/references";
import { formatProblemPath } from "../rules/problems";
import { withBuiltinStateFields, withOptional } from "./document-edits";
import { elementIds, LIST_ELEMENT_KINDS, listOf } from "./document-elements";
import { elementReference, ruleChanges } from "./element-references";

/**
 * The result of an agent edit of a draft. A failed edit names the input field and the cause, and
 * the document stays as it was.
 */
export type WorkflowDraftEditOutcome<Summary> =
  | { readonly ok: true; readonly document: WorkflowDocument; readonly summary: Summary }
  | { readonly ok: false; readonly field: string; readonly message: string };

/**
 * What an edit reads from the host: the role catalog, and the latest version of each other
 * published custom workflow. A new state copies the look of the same state ID in them.
 */
export type WorkflowDraftEditContext = Pick<WorkflowCheckContext, "roles" | "otherWorkflows">;

/** A structural problem of the input. The edit stops, and the document stays as it was. */
class DraftEditInputError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = "DraftEditInputError";
  }
}

const problemPathOf = (path: readonly PropertyKey[]): WorkflowProblemPath =>
  path.map((part) => (Number.isInteger(part) ? Number(part) : String(part)));

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/** Stops the edit with the input field and a message that tells the agent what to do. */
export const rejectEdit = (path: WorkflowProblemPath, message: string): never => {
  throw new DraftEditInputError(formatProblemPath(path), message);
};

/**
 * Runs an edit. The built-in workflow fields apply to the result, as after each editor edit. A
 * structural input problem gives a failed outcome. The edit works on copies, so the input document
 * never changes.
 */
export const runDraftEdit = <Summary>(
  edit: () => { readonly document: WorkflowDocument; readonly summary: Summary },
): WorkflowDraftEditOutcome<Summary> => {
  try {
    const result = edit();
    const document = withBuiltinStateFields(result.document);
    const parsed = workflowDocumentSchema.safeParse(document);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      const path = formatProblemPath(problemPathOf(issue.path));
      return {
        ok: false,
        field: path,
        message: `The edit makes the workflow document invalid at ${path}: ${sentence(issue.message)} Change the input so that this field stays valid.`,
      };
    }
    return { ok: true, document, summary: result.summary };
  } catch (cause) {
    if (cause instanceof DraftEditInputError)
      return { ok: false, field: cause.field, message: cause.message };
    throw cause;
  }
};

/** Checks one element with its schema, so a bad field names the input that gave it. */
export const requireValidElement = <Value>(
  schema: z.ZodType<Value>,
  value: Value,
  path: WorkflowProblemPath,
  name: string,
): Value => {
  const parsed = schema.safeParse(value);
  if (parsed.success) return value;
  const issue = parsed.error.issues[0]!;
  const at = [...path, ...problemPathOf(issue.path)];
  return rejectEdit(
    at,
    `The ${name} is not valid at ${formatProblemPath(at)}: ${sentence(issue.message)} Change this field.`,
  );
};

export const requireKnownId = (
  ids: ReadonlySet<string>,
  id: string,
  path: WorkflowProblemPath,
  name: string,
): void => {
  if (!ids.has(id))
    rejectEdit(
      path,
      `The workflow has no ${name} "${id}". Use the ID of an existing ${name}. odt_read_workflow lists them.`,
    );
};

/** Checks that a new ID is valid and that no other element of its scope uses it. */
export const requireFreeId = (
  taken: ReadonlySet<string>,
  id: string,
  path: WorkflowProblemPath,
  name: string,
): void => {
  if (id !== id.trim())
    rejectEdit(path, `Remove the spaces at the start and the end of the ${name} ID "${id}".`);
  if (id === "__proto__")
    rejectEdit(path, `The ID "__proto__" is reserved. Use another ${name} ID.`);
  if (taken.has(id))
    rejectEdit(path, `The ${name} ID "${id}" is already used. Use another ${name} ID.`);
};

export const requireUniqueIds = (
  ids: readonly string[],
  path: WorkflowProblemPath,
  name: string,
): void => {
  const seen = new Set<string>();
  ids.forEach((id, index) => {
    if (seen.has(id))
      rejectEdit([...path, index], `The ${name} "${id}" comes twice. Give each ${name} once.`);
    seen.add(id);
  });
};

/**
 * Checks that an order names each ID of a list once and nothing else, so a reorder never drops or
 * adds an element.
 */
const requireFullOrder = (
  order: readonly string[],
  ids: readonly string[],
  path: WorkflowProblemPath,
  name: string,
): void => {
  const known = new Set(ids);
  requireUniqueIds(order, path, name);
  order.forEach((id, index) => requireKnownId(known, id, [...path, index], name));
  const listed = new Set(order);
  const missing = ids.filter((id) => !listed.has(id));
  if (missing.length > 0)
    rejectEdit(
      path,
      `The order leaves out the ${name} ${missing.map((id) => `"${id}"`).join(", ")}. Name every ${name} once.`,
    );
};

export const requireCatalogRole = (
  context: WorkflowDraftEditContext,
  roleId: string,
  path: WorkflowProblemPath,
): void => {
  if (!context.roles.some(({ id }) => id === roleId))
    rejectEdit(
      path,
      `The role catalog has no role "${roleId}". Use the ID of a catalog role. odt_list_workflows lists them, and odt_create_role creates one.`,
    );
};

/**
 * Stops the edit at the first field that the item sets and that the kind of the element does not
 * have, such as the role of a human step.
 */
export const rejectFieldsOfKind = <Item>(
  fields: FieldEdits<Item>,
  path: WorkflowProblemPath,
  message: (field: string) => string,
): void => {
  for (const [field, value] of Object.entries(fields))
    if (value !== undefined) rejectEdit([...path, field], message(field));
};

/** The fields that an update sets. `null` removes an optional field, and an absent field stays. */
export type FieldEdits<Item> = { readonly [Key in keyof Item]?: Item[Key] | null | undefined };

/** The item with the fields of an update: a `null` field goes, an absent field stays. */
export const withFields = <Item extends object>(item: Item, fields: FieldEdits<Item>): Item => {
  let next = item;
  // SAFETY: the keys of `fields` are keys of `Item` by the type of `fields`.
  for (const key of Object.keys(fields) as (keyof Item)[]) {
    const value = fields[key];
    if (value === undefined) continue;
    next = withOptional(next, key, value === null ? undefined : value);
  }
  return next;
};

/** The element keys of a document: list items, launch actions, verdicts, and prompts. */
const elementKeysOf = (document: WorkflowDocument): WorkflowElementKey[] => {
  const keys: WorkflowElementKey[] = [];
  for (const kind of LIST_ELEMENT_KINDS)
    for (const { id } of listOf(document.definition, kind)) keys.push(elementKey(kind, id));
  for (const id of elementIds(document, "launchAction")) keys.push(elementKey("launchAction", id));
  for (const artifact of document.definition.artifacts)
    if (artifact.kind === "review")
      for (const verdict of artifact.verdicts) keys.push(verdictKey(artifact.id, verdict.id));
  for (const prompt of document.prompts) keys.push(elementKey("prompt", prompt.id));
  return keys;
};

/**
 * One batch of edits on a draft. It keeps the current document, and tracks what changed against
 * the first document: added and removed elements by their keys, renames, updates, and reorders.
 * The rules of the rule lists have no keys, so the summary compares them place by place.
 */
export class DraftEditBatch {
  readonly #original: WorkflowDocument;
  #document: WorkflowDocument;
  readonly #originalKeys: readonly WorkflowElementKey[];
  /** The current key of each element of the first document. */
  readonly #current: Map<WorkflowElementKey, WorkflowElementKey>;
  #updated = new Set<WorkflowElementKey>();
  readonly #reordered = new Set<WorkflowComparisonPart>();

  constructor(document: WorkflowDocument) {
    this.#original = document;
    this.#document = document;
    this.#originalKeys = elementKeysOf(document);
    this.#current = new Map(this.#originalKeys.map((key) => [key, key]));
  }

  get document(): WorkflowDocument {
    return this.#document;
  }

  /**
   * Applies an edit to the current document. The built-in state fields apply after each edit, as
   * after each editor edit, so a later edit of the batch reads them.
   */
  apply(edit: (document: WorkflowDocument) => WorkflowDocument): void {
    this.#document = withBuiltinStateFields(edit(this.#document));
  }

  update(key: WorkflowElementKey, edit: (document: WorkflowDocument) => WorkflowDocument): void {
    this.apply(edit);
    this.#updated.add(key);
  }

  reorder(part: WorkflowComparisonPart): void {
    this.#reordered.add(part);
  }

  /** Changes an element ID and every reference to it, as the editor does. */
  rename(kind: RenameableElementKind, from: string, to: string): void {
    this.apply((document) => renameWorkflowElement(document, kind, from, to));
    const fromKey = elementKey(kind, from);
    const toKey = elementKey(kind, to);
    const moved = (key: WorkflowElementKey): WorkflowElementKey => {
      if (key === fromKey) return toKey;
      // A review takes its verdicts with it.
      const verdictPrefix = `verdict:${from}/`;
      if (kind === "artifact" && key.startsWith(verdictPrefix))
        return `verdict:${to}/${key.slice(verdictPrefix.length)}`;
      return key;
    };
    for (const [original, key] of this.#current) this.#current.set(original, moved(key));
    this.#updated = new Set(Array.from(this.#updated, moved));
  }

  /**
   * What changed against the first document, by element reference. A rename of a step renames the
   * references of its launch actions too.
   */
  summary(): WorkflowDraftEditSummary {
    const before = (key: WorkflowElementKey) => elementReference(this.#original, key);
    const after = (key: WorkflowElementKey) => elementReference(this.#document, key);
    const finalKeys = elementKeysOf(this.#document);
    const present = new Set(finalKeys);
    const kept = new Set(this.#current.values());
    const added = finalKeys.filter((key) => !kept.has(key));
    const fresh = new Set(added);
    const rules = ruleChanges(this.#original.definition, this.#document.definition);
    return {
      added: [...added.map(after), ...rules.added],
      updated: [
        ...finalKeys.filter((key) => this.#updated.has(key) && !fresh.has(key)).map(after),
        ...rules.updated,
      ],
      renamed: this.#originalKeys.flatMap((key) => {
        const now = this.#current.get(key)!;
        if (!present.has(now)) return [];
        const [from, to] = [before(key), after(now)];
        return from.id === to.id ? [] : [{ from, to }];
      }),
      removed: [
        ...this.#originalKeys.filter((key) => !present.has(this.#current.get(key)!)).map(before),
        ...rules.removed,
      ],
      reordered: [...this.#reordered],
    };
  }
}

/**
 * Runs a batch of edits on a draft. The outcome has the summary of what changed against the
 * document.
 */
export const runBatchEdit = (
  document: WorkflowDocument,
  apply: (edit: DraftEditBatch) => void,
): WorkflowDraftEditOutcome<WorkflowDraftEditSummary> =>
  runDraftEdit(() => {
    const edit = new DraftEditBatch(document);
    apply(edit);
    return { document: edit.document, summary: edit.summary() };
  });

type ListOrder = {
  /** The part of the list in the summary, such as "states". */
  readonly part: WorkflowComparisonPart;
  readonly order: readonly string[];
  /** The IDs of the list in their current order. */
  readonly ids: readonly string[];
  readonly path: WorkflowProblemPath;
  /** The element name in messages, such as "state". */
  readonly name: string;
  readonly reorder: (document: WorkflowDocument) => WorkflowDocument;
};

/**
 * Checks that an order names each ID of a list once and nothing else. A new order applies and
 * shows in the summary. The same order changes nothing.
 */
export const applyOrder = (
  edit: DraftEditBatch,
  { part, order, ids, path, name, reorder }: ListOrder,
): void => {
  requireFullOrder(order, ids, path, name);
  if (order.every((id, index) => ids[index] === id)) return;
  edit.apply(reorder);
  edit.reorder(part);
};
