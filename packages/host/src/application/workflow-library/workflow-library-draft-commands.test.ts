import { afterEach, describe, expect, test } from "bun:test";
import {
  WORKFLOW_DRAFT_STALE_REASON,
  WORKFLOW_NOT_FOUND_REASON,
  type WorkflowDocument,
} from "@openducktor/contracts";
import { BUILTIN_WORKFLOW_ID } from "@openducktor/workflows";
import type { SqliteTaskStoreTestHarness } from "../../adapters/sqlite/sqlite-task-store-test-support";
import {
  createWorkflowLibraryTestKit,
  designer,
  relabel,
} from "./test-support/workflow-library-harness";
import type { WorkflowDraftMutation } from "./workflow-library-service";
import type { WorkflowLibraryServiceError } from "./workflow-library-support";

const harnesses: SqliteTaskStoreTestHarness[] = [];
afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((harness) => harness.cleanup()));
});

const setup = async () => {
  const kit = await createWorkflowLibraryTestKit();
  harnesses.push(kit.harness);
  return kit;
};

/** The details of a failed command. */
const detailsOf = (failure: WorkflowLibraryServiceError) =>
  "details" in failure ? failure.details : undefined;

const relabelled = (document: WorkflowDocument, label: string): WorkflowDocument => ({
  ...document,
  definition: { ...document.definition, label },
});

describe("workflow library draft sync", () => {
  test("the document view gives the draft time, and null for a version or the built-in workflow", async () => {
    const { service, run, publishedWithDraft } = await setup();
    const workflowId = await publishedWithDraft();
    const draft = await run(service.document({ workflowId }));
    expect(draft.kind).toBe("draft");
    expect(draft.draftUpdatedAtMs).toBeNumber();
    expect((await run(service.document({ workflowId, version: 1 }))).draftUpdatedAtMs).toBeNull();
    expect(
      (await run(service.document({ workflowId: BUILTIN_WORKFLOW_ID }))).draftUpdatedAtMs,
    ).toBeNull();
  });

  test("a draft save with an older expected time fails and keeps the newer draft", async () => {
    const { service, run, fail } = await setup();
    const { workflowId } = await run(service.create({ name: "Design flow" }));
    const read = await run(service.document({ workflowId }));
    const first = await run(
      service.saveDraft({
        workflowId,
        document: relabelled(read.document, "First"),
        expectedDraftUpdatedAtMs: read.draftUpdatedAtMs ?? null,
      }),
    );
    expect(first.draftUpdatedAtMs).toBeGreaterThan(read.draftUpdatedAtMs!);

    const stale = await fail(
      service.saveDraft({
        workflowId,
        document: relabelled(read.document, "Stale"),
        expectedDraftUpdatedAtMs: read.draftUpdatedAtMs ?? null,
      }),
    );
    expect(stale.message).toContain("has a newer draft");
    expect(detailsOf(stale)).toEqual({
      reason: WORKFLOW_DRAFT_STALE_REASON,
      currentDraftUpdatedAtMs: first.draftUpdatedAtMs,
    });
    expect(
      (
        await fail(
          service.saveDraft({
            workflowId,
            document: read.document,
            expectedDraftUpdatedAtMs: null,
          }),
        )
      ).message,
    ).toContain("has a newer draft");
    expect((await run(service.document({ workflowId }))).document.definition.label).toBe("First");

    // A save without an expected time saves over any draft.
    await run(service.saveDraft({ workflowId, document: relabelled(read.document, "Last") }));
    expect((await run(service.document({ workflowId }))).document.definition.label).toBe("Last");
  });

  test("a draft save that expects no draft fails after another writer starts a draft", async () => {
    const { service, run, fail, publishedWithDraft } = await setup();
    const workflowId = await publishedWithDraft();
    await run(service.discardDraft({ workflowId }));
    const version = await run(service.document({ workflowId }));
    expect(version.kind).toBe("version");

    const saved = await run(
      service.saveDraft({ workflowId, document: version.document, expectedDraftUpdatedAtMs: null }),
    );
    const failure = await fail(
      service.saveDraft({ workflowId, document: version.document, expectedDraftUpdatedAtMs: null }),
    );
    expect(detailsOf(failure)).toEqual({
      reason: WORKFLOW_DRAFT_STALE_REASON,
      currentDraftUpdatedAtMs: saved.draftUpdatedAtMs,
    });
  });

  test("a draft save from a superseded version fails after another writer publishes", async () => {
    const { service, run, fail, publishedWithDraft } = await setup();
    const workflowId = await publishedWithDraft();
    await run(service.discardDraft({ workflowId }));
    const read = await run(service.document({ workflowId }));
    expect(read).toMatchObject({ kind: "version", latestVersion: 1, draftUpdatedAtMs: null });

    await run(service.mutateDraft(workflowId, relabel("Published by another writer")));
    expect(await run(service.publish({ workflowId, moveTasks: [] }))).toMatchObject({
      version: 2,
    });

    const failure = await fail(
      service.saveDraft({
        workflowId,
        document: relabelled(read.document, "Stale"),
        expectedDraftUpdatedAtMs: null,
        expectedLatestVersion: read.latestVersion,
      }),
    );
    expect(failure.message).toContain("has a newer version");
    expect(detailsOf(failure)).toEqual({
      reason: WORKFLOW_DRAFT_STALE_REASON,
      currentDraftUpdatedAtMs: null,
    });
    expect(await run(service.document({ workflowId }))).toMatchObject({
      kind: "version",
      version: 2,
    });

    // A save at the current version saves.
    await run(
      service.saveDraft({
        workflowId,
        document: relabelled(read.document, "Current"),
        expectedDraftUpdatedAtMs: null,
        expectedLatestVersion: 2,
      }),
    );
    expect((await run(service.document({ workflowId }))).document.definition.label).toBe("Current");
  });

  test("a save over a newer version returns that version, so the next save from the result saves", async () => {
    const { service, run, fail, publishedWithDraft } = await setup();
    const workflowId = await publishedWithDraft();
    const read = await run(service.document({ workflowId }));
    expect(read).toMatchObject({ kind: "draft", latestVersion: 1 });
    await run(service.mutateDraft(workflowId, relabel("Published by another writer")));
    await run(service.publish({ workflowId, moveTasks: [] }));
    const baseline = {
      expectedDraftUpdatedAtMs: read.draftUpdatedAtMs ?? null,
      expectedLatestVersion: read.latestVersion,
    };
    expect(
      (
        await fail(
          service.saveDraft({
            workflowId,
            document: relabelled(read.document, "Mine"),
            ...baseline,
          }),
        )
      ).message,
    ).toContain("has a newer");

    const overwrite = await run(
      service.saveDraft({ workflowId, document: relabelled(read.document, "Mine") }),
    );
    expect(overwrite.latestVersion).toBe(2);
    const next = await run(
      service.saveDraft({
        workflowId,
        document: relabelled(read.document, "Mine again"),
        expectedDraftUpdatedAtMs: overwrite.draftUpdatedAtMs,
        expectedLatestVersion: overwrite.latestVersion,
      }),
    );
    expect(next).toMatchObject({ workflowId, latestVersion: 2 });
    expect((await run(service.document({ workflowId }))).document.definition.label).toBe(
      "Mine again",
    );
  });

  test("a save of a workflow without a version returns a null latest version after a rename", async () => {
    const { service, run } = await setup();
    const { workflowId } = await run(service.create({ name: "Design flow" }));
    const { document } = await run(service.document({ workflowId }));
    const renamed = { ...document, definition: { ...document.definition, id: "renamed" } };
    expect(await run(service.saveDraft({ workflowId, document: renamed }))).toMatchObject({
      workflowId: "renamed",
      latestVersion: null,
    });
  });

  test("draft writes in the same millisecond get later times", async () => {
    const { service, runAtFixedTime } = await setup();
    const { workflowId } = await runAtFixedTime(service.create({ name: "Design flow" }));
    const { document } = await runAtFixedTime(service.document({ workflowId }));
    const first = await runAtFixedTime(service.saveDraft({ workflowId, document }));
    const second = await runAtFixedTime(service.saveDraft({ workflowId, document }));
    const third = await runAtFixedTime(service.mutateDraft(workflowId, relabel("Third")));
    expect([first.draftUpdatedAtMs, second.draftUpdatedAtMs, third.draftUpdatedAtMs]).toEqual([
      1, 2, 3,
    ]);
  });

  test("draft writes send the draft event, and other commits send the commit event", async () => {
    const { service, run, eventScopes, draftWrites } = await setup();
    const { workflowId } = await run(service.create({ name: "Design flow" }));
    const { document } = await run(service.document({ workflowId }));
    const saved = await run(service.saveDraft({ workflowId, document }));
    const edited = await run(service.mutateDraft(workflowId, relabel("Edited")));
    await run(service.publish({ workflowId, moveTasks: [] }));
    const again = await run(service.mutateDraft(workflowId, relabel("Again")));
    await run(service.discardDraft({ workflowId }));
    await run(service.saveRole({ role: designer(), mode: "create" }));
    await run(service.updateRolePatch({ roleId: "designer", patch: { label: "Painter" } }));
    await run(service.setAvailabilityAndDefault({ workflowId, makeDefault: true }));
    expect(eventScopes()).toEqual([
      "commit",
      "draft",
      "draft",
      "commit",
      "draft",
      "commit",
      "commit",
      "commit",
      "commit",
    ]);
    expect(draftWrites()).toEqual(
      [saved, edited, again].map(({ draftUpdatedAtMs }) => ({ workflowId, draftUpdatedAtMs })),
    );
  });

  test("a missing or deleted workflow fails with the not-found reason", async () => {
    const { service, run, fail } = await setup();
    const missing = await fail(service.document({ workflowId: "missing" }));
    expect(detailsOf(missing)).toEqual({ reason: WORKFLOW_NOT_FOUND_REASON });

    const { workflowId } = await run(service.create({ name: "Design flow" }));
    const { document } = await run(service.document({ workflowId }));
    await run(service.discardDraft({ workflowId }));
    const deleted = await fail(service.saveDraft({ workflowId, document }));
    expect(deleted.message).toContain("does not exist on this host");
    expect(detailsOf(deleted)).toEqual({ reason: WORKFLOW_NOT_FOUND_REASON });
  });

  test("discard fails when the workflow has no draft", async () => {
    const { service, run, fail, publishedWithDraft, libraryEvents } = await setup();
    const workflowId = await publishedWithDraft();
    await run(service.discardDraft({ workflowId }));
    const events = libraryEvents();
    expect((await fail(service.discardDraft({ workflowId }))).message).toContain("has no draft");
    expect((await run(service.document({ workflowId }))).kind).toBe("version");
    expect(libraryEvents()).toBe(events);
  });
});

describe("workflow library draft mutation", () => {
  test("starts a draft from the latest version and returns the summary, problems, and time", async () => {
    const { service, run, publishedWithDraft } = await setup();
    const workflowId = await publishedWithDraft();
    await run(service.discardDraft({ workflowId }));
    let context: Parameters<WorkflowDraftMutation<string>>[0] | undefined;

    const result = await run(
      service.mutateDraft(workflowId, (read) => {
        context = read;
        return {
          ok: true,
          document: {
            ...read.document,
            definition: {
              ...read.document.definition,
              roles: [...read.document.definition.roles, { id: "ghost", writes: [] }],
            },
          },
          summary: "bound ghost",
        };
      }),
    );

    expect(context?.latestVersion).toBe(1);
    expect(context?.document.definition.states.map(({ id }) => id)).toContain("design");
    expect(context?.roles.map(({ id }) => id)).toContain("spec");
    expect(result).toMatchObject({ workflowId, summary: "bound ghost" });
    expect(result.problems.some(({ message }) => message.includes('Role "ghost"'))).toBe(true);
    const view = await run(service.document({ workflowId }));
    expect(view.kind).toBe("draft");
    expect(view.draftUpdatedAtMs).toBe(result.draftUpdatedAtMs);
  });

  test("a structural error changes nothing and names its field", async () => {
    const { service, run, fail, publishedWithDraft, libraryEvents } = await setup();
    const workflowId = await publishedWithDraft();
    await run(service.discardDraft({ workflowId }));
    const events = libraryEvents();

    const failure = await fail(
      service.mutateDraft(workflowId, () => ({
        ok: false,
        field: "states.design",
        message: 'State "design" is a core state.',
      })),
    );

    expect(failure).toMatchObject({
      field: "states.design",
      message: 'State "design" is a core state.',
    });
    expect((await run(service.document({ workflowId }))).kind).toBe("version");
    expect(libraryEvents()).toBe(events);
  });

  test("rejects the built-in workflow and a missing workflow", async () => {
    const { service, fail } = await setup();
    expect((await fail(service.mutateDraft(BUILTIN_WORKFLOW_ID, relabel("X")))).message).toContain(
      "odt_create_workflow",
    );
    expect(detailsOf(await fail(service.mutateDraft("missing", relabel("X"))))).toEqual({
      reason: WORKFLOW_NOT_FOUND_REASON,
    });
  });

  test("renames a workflow only before its first publication", async () => {
    const { service, run, fail } = await setup();
    const { workflowId } = await run(service.create({ name: "Design flow" }));
    const rename =
      (id: string): WorkflowDraftMutation<null> =>
      ({ document }) => ({
        ok: true,
        document: { ...document, definition: { ...document.definition, id } },
        summary: null,
      });

    expect((await run(service.mutateDraft(workflowId, rename("renamed")))).workflowId).toBe(
      "renamed",
    );
    expect(detailsOf(await fail(service.document({ workflowId })))).toEqual({
      reason: WORKFLOW_NOT_FOUND_REASON,
    });
    await run(service.publish({ workflowId: "renamed", moveTasks: [] }));
    expect((await fail(service.mutateDraft("renamed", rename("other")))).message).toContain(
      "fixed after its first publication",
    );
  });

  test("gives shared states their built-in fields", async () => {
    const { service, run } = await setup();
    const { workflowId } = await run(service.create({ name: "Design flow" }));
    await run(
      service.mutateDraft(workflowId, ({ document }) => ({
        ok: true,
        document: {
          ...document,
          definition: {
            ...document.definition,
            states: document.definition.states.map((state) =>
              state.id === "open" ? { ...state, label: "Inbox" } : state,
            ),
          },
        },
        summary: null,
      })),
    );
    const { document } = await run(service.document({ workflowId }));
    expect(document.definition.states.find(({ id }) => id === "open")?.label).toBe("Backlog");
  });
});
