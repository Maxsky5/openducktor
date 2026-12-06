import {
  WORKFLOW_DRAFT_STALE_REASON,
  type WorkflowDocument,
  type WorkflowDraftStaleDetails,
  type WorkflowProblem,
} from "@openducktor/contracts";
import {
  BUILTIN_WORKFLOW_ID,
  checkWorkflowDocument,
  versionToDocument,
  withBuiltinSharedFields,
  type WorkflowCheckContext,
  type WorkflowDraftEditOutcome,
} from "@openducktor/workflows";
import { Clock, Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type {
  StoredWorkflowRow,
  WorkflowLibraryTransaction,
} from "../../ports/workflow-library-store-port";
import {
  builtinName,
  checkContext,
  checkInputsKey,
  type DraftCheckCache,
  draftCheckKey,
  draftCounts,
  type Inputs,
  invalid,
  nextDraftTime,
  readCheckInputs,
  requireCustomWorkflow,
  requireLatestVersion,
  type Result,
  type WorkflowLibraryServiceDeps,
} from "./workflow-library-support";

/**
 * What a draft mutation reads: the draft, the latest version number, and the check context of the
 * draft (the host role catalog, the other published workflows, and the taken workflow IDs).
 */
type WorkflowDraftMutationContext = WorkflowCheckContext & {
  readonly document: WorkflowDocument;
  readonly latestVersion: number | null;
};

/**
 * A pure edit of a draft. It returns the next document and a summary for the caller, or the
 * field and the cause of a structural error. An error changes nothing.
 */
export type WorkflowDraftMutation<Summary> = (
  context: WorkflowDraftMutationContext,
) => WorkflowDraftEditOutcome<Summary>;

type WorkflowDraftMutationResult<Summary> = {
  readonly workflowId: string;
  readonly summary: Summary;
  /** The problems of the saved draft against the current host state. */
  readonly problems: WorkflowProblem[];
  readonly draftUpdatedAtMs: number;
};

/** The save refusal of a writer that read an older draft or an older published version. */
const staleDraft = (
  row: StoredWorkflowRow,
  field: "expectedDraftUpdatedAtMs" | "expectedLatestVersion",
) =>
  new HostValidationError<WorkflowDraftStaleDetails>({
    message: `Workflow "${row.workflowId}" has a newer ${field === "expectedLatestVersion" ? "version" : "draft"} on this host. Reload the latest draft, or save your edits over it.`,
    field,
    details: {
      reason: WORKFLOW_DRAFT_STALE_REASON,
      currentDraftUpdatedAtMs: row.draftUpdatedAtMs,
    },
  });

/**
 * The draft writes. Each runs in one store write transaction and sends the `draft` library event
 * with the addressed workflow ID and the new draft time.
 * Each write gets a time after the stored draft.
 */
export const createWorkflowDraftCommands = (
  { store, publishLibraryChanged }: WorkflowLibraryServiceDeps,
  draftChecks: DraftCheckCache,
) => {
  /**
   * Writes a draft at a time after the stored draft. A changed workflow ID renames a workflow
   * without a version to a free ID.
   */
  const writeDraft = (
    transaction: WorkflowLibraryTransaction,
    row: StoredWorkflowRow,
    document: WorkflowDocument,
    nowMs: number,
  ) =>
    Effect.gen(function* () {
      const workflowId = document.definition.id;
      if (workflowId !== row.workflowId) {
        if (row.latestVersion !== null)
          return yield* invalid(
            `The ID of workflow "${row.workflowId}" is fixed after its first publication. Set the workflow ID back to "${row.workflowId}".`,
            "definition.id",
          );
        if (workflowId === BUILTIN_WORKFLOW_ID || (yield* transaction.workflow(workflowId)))
          return yield* invalid(
            `Workflow ID "${workflowId}" is already used on this host. Pick another ID.`,
            "definition.id",
          );
        yield* transaction.renameWorkflow({ from: row.workflowId, to: workflowId });
      }
      const draftUpdatedAtMs = nextDraftTime(nowMs, row);
      yield* transaction.saveDraft({ workflowId, nowMs: draftUpdatedAtMs, document });
      // A rename never changes the latest version: only a workflow without a version takes a new ID.
      return { workflowId, draftUpdatedAtMs, latestVersion: row.latestVersion };
    });

  /**
   * Saves a draft. Problems never block a save. With `expectedDraftUpdatedAtMs`, the save fails
   * when the stored draft is not the draft that the writer read. With `expectedLatestVersion`, it
   * fails when the stored latest version is not the version that the writer read: a publication
   * deletes the draft, so the draft time alone does not show it. Without both, the last save wins.
   * The result gives the new baseline of the writer: the draft time and the latest version.
   */
  const saveDraft = (
    input: Inputs["workflow_draft_save"],
  ): Result<{ workflowId: string; draftUpdatedAtMs: number; latestVersion: number | null }> =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const saved = yield* store.transact("workflow-library.draft-save", (transaction) =>
        Effect.gen(function* () {
          const row = yield* requireCustomWorkflow(transaction, input.workflowId);
          const { expectedDraftUpdatedAtMs, expectedLatestVersion } = input;
          if (
            expectedDraftUpdatedAtMs !== undefined &&
            expectedDraftUpdatedAtMs !== row.draftUpdatedAtMs
          )
            return yield* staleDraft(row, "expectedDraftUpdatedAtMs");
          if (expectedLatestVersion !== undefined && expectedLatestVersion !== row.latestVersion)
            return yield* staleDraft(row, "expectedLatestVersion");
          return yield* writeDraft(transaction, row, input.document, nowMs);
        }),
      );
      publishLibraryChanged({
        scope: "draft",
        workflowId: input.workflowId,
        draftUpdatedAtMs: saved.draftUpdatedAtMs,
      });
      return saved;
    });

  /**
   * Applies a pure edit to the draft of a custom workflow in one transaction. A published workflow
   * without a draft starts a draft from its latest version, as the editor does. Problems never
   * block the save. A structural error of the edit changes nothing.
   */
  const mutateDraft = <Summary>(
    workflowId: string,
    mutate: WorkflowDraftMutation<Summary>,
  ): Result<WorkflowDraftMutationResult<Summary>> =>
    Effect.gen(function* () {
      if (workflowId === BUILTIN_WORKFLOW_ID)
        return yield* invalid(
          `The built-in workflow "${builtinName}" is read-only. Copy it first with odt_create_workflow, then edit the copy.`,
          "workflowId",
        );
      const nowMs = yield* Clock.currentTimeMillis;
      const result = yield* store.transact("workflow-library.draft-mutate", (transaction) =>
        Effect.gen(function* () {
          const row = yield* requireCustomWorkflow(transaction, workflowId);
          const draft = yield* transaction.draft(row.workflowId);
          const document =
            draft?.document ??
            versionToDocument((yield* requireLatestVersion(transaction, row)).document);
          // The context stays valid after a rename: only a workflow without a version can take a
          // new ID, and only a free one.
          const inputs = yield* readCheckInputs(transaction);
          const context = checkContext(row.workflowId, row.latestVersion, ...inputs);
          const outcome = mutate({ ...context, document, latestVersion: row.latestVersion });
          if (!outcome.ok) return yield* invalid(outcome.message, outcome.field);
          const next: WorkflowDocument = {
            ...outcome.document,
            definition: withBuiltinSharedFields(outcome.document.definition),
          };
          const saved = yield* writeDraft(transaction, row, next, nowMs);
          return {
            ...saved,
            summary: outcome.summary,
            problems: checkWorkflowDocument(next, context),
            // A draft write changes no other check input. A rename changes the workflow IDs, so
            // the list checks the renamed draft again.
            checkKey: draftCheckKey(saved.draftUpdatedAtMs, checkInputsKey(...inputs)),
          };
        }),
      );
      const { checkKey, ...mutated } = result;
      draftChecks.set(mutated.workflowId, { key: checkKey, counts: draftCounts(mutated.problems) });
      publishLibraryChanged({
        scope: "draft",
        workflowId,
        draftUpdatedAtMs: mutated.draftUpdatedAtMs,
      });
      return mutated;
    });

  return { saveDraft, mutateDraft };
};
