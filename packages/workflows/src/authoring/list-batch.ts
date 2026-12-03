import type { WorkflowDocument, WorkflowProblemPath } from "@openducktor/contracts";
import type { z } from "zod";
import {
  elementKey,
  parseElementKey,
  type RenameableElementKind,
  renameWorkflowElement,
} from "../library/references";
import { type CreatedElement, deleteElement, updateElement } from "./document-edits";
import { type ElementOf, elementIds, findElement, type ListElementKind } from "./document-elements";
import {
  type DraftEditBatch,
  type FieldEdits,
  rejectEdit,
  requireFreeId,
  requireKnownId,
  requireValidElement,
  withFields,
} from "./draft-edit-batch";

/** A definition list whose elements a draft can rename: every list but the issue types. */
type EditableListKind = Exclude<ListElementKind, "issueType"> & RenameableElementKind;

type ListRename = { readonly from: string; readonly to: string };

type ListBatch<Add, Update, Rename = ListRename, Remove = string> = {
  readonly add?: readonly Add[] | undefined;
  readonly update?: readonly Update[] | undefined;
  readonly rename?: readonly Rename[] | undefined;
  readonly remove?: readonly Remove[] | undefined;
};

/** A new element and the document that holds it. */
export type CreatedWithId = { readonly document: WorkflowDocument; readonly id: string };

/**
 * The list that a batch item edits: a definition list, the launch actions of the workflow, or the
 * verdicts of one review.
 */
export type ItemList = {
  /** The IDs of the list. A new ID must not be one of them. */
  readonly ids: ReadonlySet<string>;
  /** The element name in a message about an unknown ID, if not the name of the rules. */
  readonly knownName?: string;
  /** The element ID of a list ID, if not the same. A verdict ID names its review: `qa/approved`. */
  readonly elementId?: (id: string) => string;
  /** Checks the element with the ID after an add or an update. */
  readonly requireValid: (
    document: WorkflowDocument,
    id: string,
    path: WorkflowProblemPath,
  ) => void;
  /** Removes the element with the ID, or stops the edit when the element must stay. */
  readonly remove: (
    document: WorkflowDocument,
    id: string,
    path: WorkflowProblemPath,
  ) => WorkflowDocument;
};

type RemovedId = { readonly id: string; readonly path: WorkflowProblemPath };

/** How a tool edits one list of elements. */
export type ListRules<Add, Update, Rename = ListRename, Remove = string> = {
  readonly kind: RenameableElementKind;
  /** The element name in messages, such as "state". */
  readonly name: string;
  /**
   * Checks the scope of an item, such as the review of a verdict, and gives the list that the item
   * edits.
   */
  readonly list: (
    document: WorkflowDocument,
    item: Add | Update | Rename | Remove,
    path: WorkflowProblemPath,
  ) => ItemList;
  /** Checks the owner of a new element, such as the agent step of a new launch action. */
  readonly requireOwner?: (
    document: WorkflowDocument,
    item: Add,
    path: WorkflowProblemPath,
  ) => void;
  /**
   * Creates the element with the editor function and sets the fields of the item. The new element
   * takes the requested ID when the item has one.
   */
  readonly create: (
    document: WorkflowDocument,
    item: Add,
    path: WorkflowProblemPath,
  ) => CreatedWithId;
  /** Sets the fields of an update item on the element with the ID. */
  readonly update: (
    document: WorkflowDocument,
    id: string,
    item: Update,
    path: WorkflowProblemPath,
  ) => WorkflowDocument;
  /** Why an element keeps its ID and stays, or undefined. */
  readonly fixedReason?: (id: string) => string | undefined;
} & (Remove extends string
  ? {
      /** The ID that a remove item names, and the field path of that ID. The item by default. */
      readonly removedId?: (item: Remove, path: WorkflowProblemPath) => RemovedId;
    }
  : { readonly removedId: (item: Remove, path: WorkflowProblemPath) => RemovedId });

/** The created element under the requested ID, with every reference to it. */
export const withRequestedId = (
  created: CreatedElement,
  kind: RenameableElementKind,
  requested: string | undefined,
): CreatedWithId => {
  const { id } = parseElementKey(created.key);
  if (requested === undefined || requested === id) return { document: created.document, id };
  return { document: renameWorkflowElement(created.document, kind, id, requested), id: requested };
};

/** The rules of a list of the definition, such as the states. */
export const definitionListRules = <Kind extends EditableListKind, Add, Update>({
  schema,
  ...rules
}: Omit<ListRules<Add, Update>, "kind" | "list"> & {
  readonly kind: Kind;
  readonly schema: z.ZodType<ElementOf<Kind>>;
}): ListRules<Add, Update> => ({
  ...rules,
  list: (document) => ({
    ids: elementIds(document, rules.kind),
    requireValid: (current, id, path) => {
      const element = findElement(current.definition, rules.kind, id);
      if (element) requireValidElement(schema, element, path, `${rules.name} "${id}"`);
    },
    remove: (current, id) => deleteElement(current, elementKey(rules.kind, id)),
  }),
});

/**
 * The rules of a definition list whose items are fields of the element. The editor function
 * creates the element from the add item, and then the fields of the item apply. The item ID is the
 * element ID at that point, so it changes nothing.
 */
export const fieldListRules = <
  Kind extends EditableListKind,
  Add extends { readonly id?: string | undefined } & FieldEdits<ElementOf<Kind>>,
  Update extends { readonly id: string } & FieldEdits<ElementOf<Kind>>,
>(
  kind: Kind,
  name: string,
  schema: z.ZodType<ElementOf<Kind>>,
  add: (document: WorkflowDocument, item: Add) => CreatedElement,
): ListRules<Add, Update> => {
  const setFields = (document: WorkflowDocument, id: string, item: Add | Update) =>
    updateElement(document, kind, id, (element) => withFields<ElementOf<Kind>>(element, item));
  return definitionListRules<Kind, Add, Update>({
    kind,
    name,
    schema,
    create: (document, item) => {
      const created = withRequestedId(add(document, item), kind, item.id);
      return { id: created.id, document: setFields(created.document, created.id, item) };
    },
    update: setFields,
  });
};

export const addListItems = <
  Add extends { readonly id?: string | undefined },
  Update,
  Rename,
  Remove,
>(
  edit: DraftEditBatch,
  rules: ListRules<Add, Update, Rename, Remove>,
  items: readonly Add[] | undefined,
  base: WorkflowProblemPath,
): void =>
  items?.forEach((item, index) => {
    const path = [...base, index];
    rules.requireOwner?.(edit.document, item, path);
    const list = rules.list(edit.document, item, path);
    if (item.id !== undefined) requireFreeId(list.ids, item.id, [...path, "id"], rules.name);
    let id = "";
    edit.apply((document) => {
      const created = rules.create(document, item, path);
      id = created.id;
      return created.document;
    });
    list.requireValid(edit.document, id, path);
  });

export const updateListItems = <Add, Update extends { readonly id: string }, Rename, Remove>(
  edit: DraftEditBatch,
  rules: ListRules<Add, Update, Rename, Remove>,
  items: readonly Update[] | undefined,
  base: WorkflowProblemPath,
): void =>
  items?.forEach((item, index) => {
    const path = [...base, index];
    const list = rules.list(edit.document, item, path);
    requireKnownId(list.ids, item.id, [...path, "id"], list.knownName ?? rules.name);
    const elementId = list.elementId?.(item.id) ?? item.id;
    edit.update(elementKey(rules.kind, elementId), (document) =>
      rules.update(document, item.id, item, path),
    );
    list.requireValid(edit.document, item.id, path);
  });

export const renameListItems = <Add, Update, Rename extends ListRename, Remove>(
  edit: DraftEditBatch,
  rules: ListRules<Add, Update, Rename, Remove>,
  items: readonly Rename[] | undefined,
  base: WorkflowProblemPath,
): void =>
  items?.forEach((item, index) => {
    const { from, to } = item;
    const path = [...base, index];
    const list = rules.list(edit.document, item, path);
    requireKnownId(list.ids, from, [...path, "from"], list.knownName ?? rules.name);
    const fixed = rules.fixedReason?.(from);
    if (fixed !== undefined) rejectEdit([...path, "from"], fixed);
    requireFreeId(list.ids, to, [...path, "to"], rules.name);
    const elementId = list.elementId ?? ((id: string) => id);
    edit.rename(rules.kind, elementId(from), elementId(to));
  });

export const removeListItems = <Add, Update, Rename, Remove>(
  edit: DraftEditBatch,
  rules: ListRules<Add, Update, Rename, Remove>,
  items: readonly Remove[] | undefined,
  base: WorkflowProblemPath,
): void =>
  items?.forEach((item, index) => {
    const path = [...base, index];
    // SAFETY: rules without removedId have string remove items, by the type of ListRules.
    const { id, path: idPath } = rules.removedId?.(item, path) ?? { id: item as string, path };
    const list = rules.list(edit.document, item, path);
    requireKnownId(list.ids, id, idPath, list.knownName ?? rules.name);
    const fixed = rules.fixedReason?.(id);
    if (fixed !== undefined) rejectEdit(idPath, fixed);
    edit.apply((document) => list.remove(document, id, path));
  });

/** Applies the add, update, rename, and remove parts of a batch on one list, in this order. */
export const applyListBatch = <
  Add extends { readonly id?: string | undefined },
  Update extends { readonly id: string },
  Rename extends ListRename,
  Remove,
>(
  edit: DraftEditBatch,
  rules: ListRules<Add, Update, Rename, Remove>,
  batch: ListBatch<Add, Update, Rename, Remove>,
  base: WorkflowProblemPath = [],
): void => {
  addListItems(edit, rules, batch.add, [...base, "add"]);
  updateListItems(edit, rules, batch.update, [...base, "update"]);
  renameListItems(edit, rules, batch.rename, [...base, "rename"]);
  removeListItems(edit, rules, batch.remove, [...base, "remove"]);
};
