import { expect } from "bun:test";
import type { WorkflowDocument } from "@openducktor/contracts";
import type { WorkflowDraftEditOutcome } from "../src/authoring/draft-edit-batch";

/** The outcome of an edit that must succeed. */
export const requireEdit = <Summary>(outcome: WorkflowDraftEditOutcome<Summary>) => {
  if (!outcome.ok) throw new Error(`${outcome.field}: ${outcome.message}`);
  return outcome;
};

/** Expects that the edit names `field` and leaves the document as it was. */
export const expectRejectedEdit = (
  document: WorkflowDocument,
  edit: (document: WorkflowDocument) => WorkflowDraftEditOutcome<unknown>,
  field: string,
): void => {
  const before = structuredClone(document);
  const outcome = edit(document);
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) expect(outcome.field).toBe(field);
  expect(document).toEqual(before);
};
