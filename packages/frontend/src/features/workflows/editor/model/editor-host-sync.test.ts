import { describe, expect, test } from "bun:test";
import {
  WORKFLOW_DRAFT_STALE_REASON,
  WORKFLOW_NOT_FOUND_REASON,
  type WorkflowDocument,
  type WorkflowDocumentView,
  type WorkflowDraftSaveResult,
} from "@openducktor/contracts";
import type { WorkflowLibraryChange } from "@openducktor/frontend-core/queries/workflow-library-changes";
import { HostInvokeError } from "@openducktor/host-client";
import { addState, elementKey, newWorkflowDocument, updateElement } from "@openducktor/workflows";
import { autoLayout } from "./canvas-layout";
import { AUTOSAVE_DELAY_MS } from "./draft-autosave";
import { createEditorHostSync } from "./editor-host-sync";
import { createEditorStore } from "./editor-store";

type PendingSave = {
  readonly document: WorkflowDocument;
  /** The draft time of the baseline, or undefined for a save over any host draft. */
  readonly expected: number | null | undefined;
  readonly expectedLatestVersion: number | null | undefined;
  readonly resolve: (draftUpdatedAtMs: number) => void;
  readonly reject: (cause: Error) => void;
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const COMMIT: WorkflowLibraryChange = { kind: "commit" };
const draftWrite = (workflowId: string, draftUpdatedAtMs: number): WorkflowLibraryChange => ({
  kind: "draft",
  write: { workflowId, draftUpdatedAtMs },
});

const seedDocument = (): WorkflowDocument =>
  addState(newWorkflowDocument("flow", "Flow"), "Design review").document;

const draftView = (document: WorkflowDocument, draftUpdatedAtMs: number): WorkflowDocumentView => ({
  workflowId: "flow",
  source: "custom",
  kind: "draft",
  version: null,
  latestVersion: null,
  draftUpdatedAtMs,
  document,
});

const hostError = (details: { reason: string; currentDraftUpdatedAtMs?: number | null }) =>
  new HostInvokeError("The host refused it.", null, undefined, undefined, details);

/** An editable editor whose saves and reads wait until the test settles them. */
const setup = ({ readOnly = false }: { readOnly?: boolean } = {}) => {
  const saves: PendingSave[] = [];
  const reads: { resolve: (view: WorkflowDocumentView) => void; reject: (e: Error) => void }[] = [];
  const errors: unknown[] = [];
  const document = seedDocument();
  const store = createEditorStore(
    {
      workflowId: "flow",
      document,
      readOnly,
      hasDraft: true,
      draftUpdatedAtMs: 10,
      latestVersion: null,
      viewPositions: autoLayout(document.definition),
    },
    {
      saveDraft: (workflowId, saved, baseline) =>
        new Promise((resolve, reject) => {
          saves.push({
            document: saved,
            expected: baseline?.expectedDraftUpdatedAtMs,
            expectedLatestVersion: baseline?.expectedLatestVersion,
            resolve: (draftUpdatedAtMs) => resolve({ workflowId, draftUpdatedAtMs }),
            reject,
          });
        }),
    },
  );
  const sync = createEditorHostSync(store, {
    readDocument: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
    reportError: (cause) => errors.push(cause),
  });
  /** Runs a check that reads `view` from the host. */
  const checkWith = async (view: WorkflowDocumentView) => {
    const checked = sync.handleChange(COMMIT);
    await flush();
    reads.at(-1)!.resolve(view);
    await checked;
  };
  const edit = (label: string) =>
    store
      .getState()
      .change((current) =>
        updateElement(current, "state", "design_review", (state) => ({ ...state, label })),
      );
  return { store, sync, saves, reads, errors, checkWith, edit };
};

describe("editor host sync", () => {
  test("an echo of the own save keeps the undo history, the selection, and the document", async () => {
    const { store, saves, checkWith, edit } = setup();
    store.getState().select(elementKey("state", "design_review"));
    edit("Review");
    store.getState().flushSave();
    expect(saves[0]!.expected).toBe(10);
    saves[0]!.resolve(11);
    await flush();
    const before = store.getState();

    await checkWith(draftView(before.document, 11));

    const after = store.getState();
    expect(after.document).toBe(before.document);
    expect(after.past).toHaveLength(1);
    expect(after.selection).toBe(before.selection);
    expect(after.draftUpdatedAtMs).toBe(11);
  });

  test("a host change without local edits reloads in place and keeps the boxes", async () => {
    const { store, checkWith, saves } = setup();
    store.getState().select(elementKey("state", "design_review"));
    store.getState().setPositions({ design_review: { x: 500, y: 40 } });
    const host = addState(store.getState().document, "QA").document;

    await checkWith({ ...draftView(host, 20), latestVersion: null });

    const state = store.getState();
    expect(state.document).toBe(host);
    expect(state.draftUpdatedAtMs).toBe(20);
    expect(state.past).toHaveLength(0);
    expect(state.selection?.key).toBe(elementKey("state", "design_review"));
    expect(state.viewPositions.design_review).toEqual({ x: 500, y: 40 });
    expect(Object.hasOwn(state.viewPositions, "qa")).toBe(true);
    expect(state.syncNotice).toBeNull();
    expect(saves).toHaveLength(0);
  });

  test("a host change lays out boxes that the user did not move, as a reload does", async () => {
    const { store, checkWith } = setup();
    const host = addState(store.getState().document, "QA").document;

    await checkWith(draftView(host, 20));

    expect(store.getState().viewPositions).toEqual(autoLayout(host.definition));
  });

  test("a publication elsewhere loads the version and its number", async () => {
    const { store, checkWith } = setup();
    const version: WorkflowDocumentView = {
      ...draftView(store.getState().document, 0),
      kind: "version",
      version: 1,
      latestVersion: 1,
      draftUpdatedAtMs: null,
    };
    await checkWith(version);
    expect(store.getState()).toMatchObject({ hasDraft: false, latestVersion: 1 });
  });

  test("a host change during unsaved edits shows the conflict and stops the autosave", async () => {
    const { store, checkWith, saves, edit } = setup();
    edit("Mine");
    const local = store.getState().document;

    await checkWith(draftView(seedDocument(), 20));

    expect(store.getState().syncNotice).toEqual({ kind: "conflict" });
    expect(store.getState().document).toBe(local);
    await new Promise((resolve) => setTimeout(resolve, AUTOSAVE_DELAY_MS + 20));
    expect(saves).toHaveLength(0);
  });

  test("keep my edits saves over the host draft once, then autosave sends the new time", async () => {
    const { store, checkWith, saves, edit } = setup();
    edit("Mine");
    await checkWith(draftView(seedDocument(), 20));

    store.getState().keepLocalEdits();
    expect(saves).toHaveLength(1);
    expect(saves[0]!.expected).toBeUndefined();
    expect(saves[0]!.document).toBe(store.getState().document);
    saves[0]!.resolve(21);
    await flush();
    expect(store.getState()).toMatchObject({
      syncNotice: null,
      draftUpdatedAtMs: 21,
      save: { status: "saved" },
    });

    edit("Mine again");
    store.getState().flushSave();
    expect(saves[1]!.expected).toBe(21);
  });

  test("a failed save of keep my edits shows the conflict again and asks again", async () => {
    const { store, checkWith, saves, edit } = setup();
    edit("Mine");
    await checkWith(draftView(seedDocument(), 20));

    store.getState().keepLocalEdits();
    saves[0]!.reject(new Error("Host is offline."));
    await flush();
    expect(store.getState().syncNotice).toEqual({ kind: "conflict" });

    edit("Mine again");
    store.getState().flushSave();
    store.getState().retrySave();
    expect(saves).toHaveLength(1);

    store.getState().keepLocalEdits();
    expect(saves).toHaveLength(2);
    expect(saves[1]!.expected).toBeUndefined();
    expect(saves[1]!.document).toBe(store.getState().document);
  });

  test("a save sends the latest version of the baseline", async () => {
    const { store, checkWith, saves, edit } = setup();
    await checkWith({
      ...draftView(store.getState().document, 0),
      kind: "version",
      version: 1,
      latestVersion: 1,
      draftUpdatedAtMs: null,
    });
    edit("Mine");
    store.getState().flushSave();
    expect(saves[0]).toMatchObject({ expected: null, expectedLatestVersion: 1 });

    // The result of an older host has no latest version, so the baseline keeps its version.
    saves[0]!.resolve(11);
    await flush();
    edit("Mine again");
    store.getState().flushSave();
    expect(saves[1]).toMatchObject({ expected: 11, expectedLatestVersion: 1 });
  });

  test("a read that a save outran drops its result and reads again", async () => {
    const { store, sync, reads, saves, edit } = setup();
    const old = store.getState().document;
    const checked = sync.handleChange(COMMIT);
    await flush();
    edit("Mine");
    store.getState().flushSave();
    saves[0]!.resolve(11);
    await flush();
    const mine = store.getState().document;

    reads[0]!.resolve(draftView(old, 10));
    await flush();
    expect(store.getState().document).toBe(mine);
    expect(store.getState().past).toHaveLength(1);
    expect(reads).toHaveLength(2);

    reads[1]!.resolve(draftView(mine, 11));
    await checked;
    expect(store.getState()).toMatchObject({
      document: mine,
      draftUpdatedAtMs: 11,
      syncNotice: null,
    });
    expect(store.getState().past).toHaveLength(1);
  });

  test("reload latest draft reads again when a save ends during its read", async () => {
    const { store, sync, reads, saves, edit } = setup();
    const old = store.getState().document;
    edit("Mine");
    store.getState().flushSave();
    const reloaded = sync.reloadLatest();
    await flush();
    saves[0]!.resolve(11);
    await flush();
    const mine = store.getState().document;

    reads[0]!.resolve(draftView(old, 10));
    await flush();
    expect(reads).toHaveLength(2);
    reads[1]!.resolve(draftView(mine, 11));
    await reloaded;
    expect(store.getState()).toMatchObject({ document: mine, draftUpdatedAtMs: 11 });
  });

  test("reload latest draft drops the local edits and resumes", async () => {
    const { store, sync, reads, checkWith, saves, edit } = setup();
    edit("Mine");
    const host = draftView(seedDocument(), 20);
    await checkWith(host);

    const reloaded = sync.reloadLatest();
    await flush();
    reads.at(-1)!.resolve(host);
    await reloaded;

    expect(store.getState()).toMatchObject({
      document: host.document,
      syncNotice: null,
      draftUpdatedAtMs: 20,
      save: { status: "saved" },
    });
    expect(store.getState().past).toHaveLength(0);
    edit("Next");
    store.getState().flushSave();
    expect(saves[0]!.expected).toBe(20);
  });

  test("a refused stale save shows the conflict and Retry does not save again", async () => {
    const { store, saves, edit } = setup();
    edit("Mine");
    store.getState().flushSave();
    saves[0]!.reject(
      hostError({ reason: WORKFLOW_DRAFT_STALE_REASON, currentDraftUpdatedAtMs: 30 }),
    );
    await flush();

    expect(store.getState().syncNotice).toEqual({ kind: "conflict" });
    store.getState().retrySave();
    edit("More");
    store.getState().flushSave();
    expect(saves).toHaveLength(1);
  });

  test("a workflow that is gone stops the autosave", async () => {
    const { store, sync, reads, saves, edit } = setup();
    const checked = sync.handleChange(COMMIT);
    await flush();
    reads[0]!.reject(hostError({ reason: WORKFLOW_NOT_FOUND_REASON }));
    await checked;

    expect(store.getState().syncNotice).toEqual({ kind: "missing" });
    edit("Mine");
    store.getState().flushSave();
    expect(saves).toHaveLength(0);
    await sync.handleChange(COMMIT);
    expect(reads).toHaveLength(1);
  });

  test("a check during a running save waits for the save, so its echo is no conflict", async () => {
    const { store, sync, reads, saves, edit } = setup();
    edit("Mine");
    store.getState().flushSave();
    await sync.handleChange(COMMIT);
    expect(reads).toHaveLength(0);

    saves[0]!.resolve(11);
    await flush();
    expect(reads).toHaveLength(1);
    reads[0]!.resolve(draftView(store.getState().document, 11));
    await flush();

    expect(store.getState().syncNotice).toBeNull();
    expect(store.getState().past).toHaveLength(1);
  });

  test("the event of the own save matches the baseline and reads nothing", async () => {
    const { store, sync, reads, saves, edit } = setup();
    edit("Mine");
    store.getState().flushSave();
    saves[0]!.resolve(11);
    await flush();

    await sync.handleChange(draftWrite("flow", 11));

    expect(reads).toHaveLength(0);
    expect(store.getState()).toMatchObject({ draftUpdatedAtMs: 11, syncNotice: null });
  });

  test("a draft event of another workflow reads nothing", async () => {
    const { sync, reads } = setup();
    await sync.handleChange(draftWrite("other", 50));
    expect(reads).toHaveLength(0);
  });

  test("the event of the own save during that save reads nothing after the save", async () => {
    const { store, sync, reads, saves, edit } = setup();
    edit("Mine");
    store.getState().flushSave();
    await sync.handleChange(draftWrite("flow", 11));
    saves[0]!.resolve(11);
    await flush();
    expect(reads).toHaveLength(0);
  });

  test("the event of a first save during a queued second save reads nothing", async () => {
    const { store, sync, reads, saves, edit } = setup();
    edit("First");
    store.getState().flushSave();
    edit("Second");
    store.getState().flushSave();
    saves[0]!.resolve(11);
    await flush();
    expect(store.getState().saveInFlight).toBe(true);

    await sync.handleChange(draftWrite("flow", 11));
    saves[1]!.resolve(12);
    await flush();
    await sync.handleChange(draftWrite("flow", 12));

    expect(reads).toHaveLength(0);
    expect(store.getState().draftUpdatedAtMs).toBe(12);
  });

  test("a draft write of another writer during a save reads after the save", async () => {
    const { store, sync, reads, saves, edit } = setup();
    edit("Mine");
    store.getState().flushSave();
    await sync.handleChange(draftWrite("flow", 15));
    saves[0]!.resolve(11);
    await flush();
    expect(reads).toHaveLength(1);
  });

  test("a draft write of another writer reads the draft", async () => {
    const { sync, reads } = setup();
    void sync.handleChange(draftWrite("flow", 20));
    await flush();
    expect(reads).toHaveLength(1);
  });

  test("a read-only view keeps its document", async () => {
    const { sync, reads } = setup({ readOnly: true });
    await sync.handleChange(COMMIT);
    expect(reads).toHaveLength(0);
  });

  test("a failed read of a waiting check goes to the error report", async () => {
    const { store, sync, reads, saves, errors, edit } = setup();
    edit("Mine");
    store.getState().flushSave();
    await sync.handleChange(COMMIT);
    saves[0]!.resolve(11);
    await flush();
    reads[0]!.reject(new Error("Host is offline."));
    await flush();
    expect(errors).toEqual([new Error("Host is offline.")]);
  });
});

/**
 * A host with one workflow that keeps the save rules of `workflow_draft_save`: a save with a
 * baseline fails when the stored draft time or the latest version changed. The save result gives
 * the new draft time and the stored latest version.
 */
const createHost = (seed: WorkflowDocument) => {
  let clock = 10;
  let document = seed;
  let draftUpdatedAtMs: number | null = null;
  let latestVersion = 1;
  const view = (): WorkflowDocumentView => ({
    workflowId: "flow",
    source: "custom",
    kind: draftUpdatedAtMs === null ? "version" : "draft",
    version: draftUpdatedAtMs === null ? latestVersion : null,
    latestVersion,
    draftUpdatedAtMs,
    document,
  });
  return {
    view,
    /** Another writer publishes the next version, which deletes the draft. */
    publishElsewhere: () => {
      draftUpdatedAtMs = null;
      latestVersion += 1;
    },
    saveDraft: async (
      workflowId: string,
      saved: WorkflowDocument,
      baseline?: { expectedDraftUpdatedAtMs: number | null; expectedLatestVersion: number | null },
    ): Promise<WorkflowDraftSaveResult> => {
      if (
        baseline !== undefined &&
        (baseline.expectedDraftUpdatedAtMs !== draftUpdatedAtMs ||
          baseline.expectedLatestVersion !== latestVersion)
      )
        throw hostError({
          reason: WORKFLOW_DRAFT_STALE_REASON,
          currentDraftUpdatedAtMs: draftUpdatedAtMs,
        });
      clock += 1;
      document = saved;
      draftUpdatedAtMs = clock;
      return { workflowId, draftUpdatedAtMs: clock, latestVersion };
    },
  };
};

describe("editor host sync with the host save rules", () => {
  test("after keep my edits over a newer version, the next edit saves without a conflict", async () => {
    const document = seedDocument();
    const host = createHost(document);
    const refusals: unknown[] = [];
    const store = createEditorStore(
      {
        workflowId: "flow",
        document,
        readOnly: false,
        hasDraft: false,
        draftUpdatedAtMs: null,
        latestVersion: 1,
        viewPositions: autoLayout(document.definition),
      },
      {
        saveDraft: (workflowId, saved, baseline) =>
          host.saveDraft(workflowId, saved, baseline).catch((cause: unknown) => {
            refusals.push(cause);
            throw cause;
          }),
      },
    );
    const sync = createEditorHostSync(store, {
      readDocument: async () => host.view(),
      reportError: (cause) => refusals.push(cause),
    });
    const edit = (label: string) =>
      store
        .getState()
        .change((current) =>
          updateElement(current, "state", "design_review", (state) => ({ ...state, label })),
        );
    const save = async () => {
      store.getState().flushSave();
      await flush();
    };

    store.getState().select(elementKey("state", "design_review"));
    edit("Mine");
    host.publishElsewhere();
    await sync.handleChange(COMMIT);
    expect(store.getState().syncNotice).toEqual({ kind: "conflict" });

    const mine = store.getState().document;
    store.getState().keepLocalEdits();
    await flush();
    await sync.handleChange(draftWrite("flow", host.view().draftUpdatedAtMs!));
    expect(store.getState()).toMatchObject({
      document: mine,
      hasDraft: true,
      draftUpdatedAtMs: 11,
      latestVersion: 2,
      syncNotice: null,
      save: { status: "saved" },
    });
    expect(store.getState().past).toHaveLength(1);
    expect(store.getState().selection?.key).toBe(elementKey("state", "design_review"));

    edit("Mine again");
    await save();
    expect(refusals).toEqual([]);
    expect(store.getState()).toMatchObject({
      syncNotice: null,
      draftUpdatedAtMs: 12,
      save: { status: "saved" },
    });
    expect(store.getState().past).toHaveLength(2);
    expect(host.view().document).toBe(store.getState().document);
  });
});
