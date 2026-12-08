import { describe, expect, test } from "bun:test";
import type { WorkflowDocumentView, WorkflowLibraryInputs } from "@openducktor/contracts";
import { workflowLibraryQueryKeys } from "@openducktor/frontend-core/queries/workflow-library";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { newWorkflowDocument } from "@openducktor/workflows";
import { act, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter, Route, Routes, useNavigate, useParams } from "react-router";
import { QueryProvider } from "@/test-utils/query-provider";
import { useEditorSession } from "./use-editor-session";

const view = (version: number | null, name = "Bug fix"): WorkflowDocumentView => ({
  workflowId: "bug_fix",
  source: "custom",
  kind: version === null ? "draft" : "version",
  version,
  latestVersion: 11,
  document: newWorkflowDocument("bug_fix", name),
});

let goTo: (path: string) => void = () => {};
let openSession: ReturnType<typeof useEditorSession>["session"] = null;

function SessionProbe(): ReactElement {
  const params = useParams();
  goTo = useNavigate();
  const routeVersion = params.version === undefined ? null : Number(params.version);
  const { session, switching, error } = useEditorSession(params.workflowId ?? "", routeVersion);
  openSession = session;
  return (
    <>
      <output aria-label="Session">
        {session ? `${session.routeId} ${session.routeVersion ?? "draft"}` : "loading"}
      </output>
      <output aria-label="Workflow name">{session?.seed.document.definition.label}</output>
      <output aria-label="Read error">{error ? "failed" : ""}</output>
      <output aria-label="Switching">{switching ? "yes" : "no"}</output>
    </>
  );
}

describe("useEditorSession", () => {
  test("opens the draft after a version view of the same workflow", async () => {
    const connection = createTestClientConnection({
      client: {
        workflowDocumentGet: async (input: { workflowId: string; version?: number }) =>
          view(input.version ?? null),
      },
    });
    render(
      <QueryProvider connection={connection}>
        <MemoryRouter initialEntries={["/workflows/bug_fix/versions/11"]}>
          <Routes>
            <Route path="/workflows/:workflowId" element={<SessionProbe />} />
            <Route path="/workflows/:workflowId/versions/:version" element={<SessionProbe />} />
          </Routes>
        </MemoryRouter>
      </QueryProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText("Session").textContent).toBe("bug_fix 11"));

    act(() => goTo("/workflows/bug_fix"));

    await waitFor(() => expect(screen.getByLabelText("Session").textContent).toBe("bug_fix draft"));
  });

  test("keeps the open session and its view while another version loads", async () => {
    const held = Promise.withResolvers<void>();
    const connection = createTestClientConnection({
      client: {
        workflowDocumentGet: async (input: { workflowId: string; version?: number }) => {
          if (input.version === 10) await held.promise;
          return view(input.version ?? null);
        },
      },
    });
    render(
      <QueryProvider connection={connection}>
        <MemoryRouter initialEntries={["/workflows/bug_fix"]}>
          <Routes>
            <Route path="/workflows/:workflowId" element={<SessionProbe />} />
            <Route path="/workflows/:workflowId/versions/:version" element={<SessionProbe />} />
          </Routes>
        </MemoryRouter>
      </QueryProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText("Session").textContent).toBe("bug_fix draft"));
    const draft = openSession!;

    act(() => goTo("/workflows/bug_fix/versions/10"));
    // The page shows no skeleton while the version reads, and the draft on screen takes no edit.
    expect(screen.getByLabelText("Session").textContent).toBe("bug_fix draft");
    expect(screen.getByLabelText("Switching").textContent).toBe("yes");

    await act(async () => held.resolve());
    await waitFor(() => expect(screen.getByLabelText("Session").textContent).toBe("bug_fix 10"));
    expect(screen.getByLabelText("Switching").textContent).toBe("no");
    // A new store, in the same view, so the editor stays mounted.
    expect(openSession!.id).not.toBe(draft.id);
    expect(openSession!.viewKey).toBe(draft.viewKey);
  });

  test("shows the read error of a new route instead of the open session", async () => {
    const connection = createTestClientConnection({
      client: {
        workflowDocumentGet: async (input: { workflowId: string; version?: number }) => {
          if (input.version === 99) throw new Error("Workflow has no version 99.");
          return view(input.version ?? null);
        },
      },
    });
    render(
      <QueryProvider connection={connection}>
        <MemoryRouter initialEntries={["/workflows/bug_fix"]}>
          <Routes>
            <Route path="/workflows/:workflowId" element={<SessionProbe />} />
            <Route path="/workflows/:workflowId/versions/:version" element={<SessionProbe />} />
          </Routes>
        </MemoryRouter>
      </QueryProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText("Session").textContent).toBe("bug_fix draft"));

    act(() => goTo("/workflows/bug_fix/versions/99"));

    await waitFor(() => expect(screen.getByLabelText("Read error").textContent).toBe("failed"));
    expect(screen.getByLabelText("Session").textContent).toBe("loading");
  });

  test("a save over a host draft that keeps the local edits marks the library list stale", async () => {
    const connection = createTestClientConnection({
      client: {
        workflowDocumentGet: async () => ({ ...view(null), draftUpdatedAtMs: 40 }),
        workflowDraftSave: async () => ({ workflowId: "bug_fix", draftUpdatedAtMs: 41 }),
      },
    });
    const { queryClient } = connection;
    render(
      <QueryProvider connection={connection}>
        <MemoryRouter initialEntries={["/workflows/bug_fix"]}>
          <Routes>
            <Route path="/workflows/:workflowId" element={<SessionProbe />} />
          </Routes>
        </MemoryRouter>
      </QueryProvider>,
    );
    await waitFor(() => expect(openSession).not.toBeNull());
    const { store } = openSession!;
    queryClient.setQueryData(workflowLibraryQueryKeys.list, { workflows: [] });

    // The host draft can be gone after the conflict, so this save without a baseline can create it.
    await act(async () => {
      store.getState().showSyncNotice({ kind: "conflict" });
      store.getState().keepLocalEdits();
      await store.getState().saveNow();
    });

    expect(queryClient.getQueryState(workflowLibraryQueryKeys.list)?.isInvalidated).toBe(true);
  });

  test("seeds from the host, not from a hover read that a library change made stale", async () => {
    const connection = createTestClientConnection({
      client: { workflowDocumentGet: async () => view(null, "Imported") },
    });
    const { queryClient } = connection;
    queryClient.setQueryData(workflowLibraryQueryKeys.document("bug_fix", null), view(null));
    await queryClient.invalidateQueries({ queryKey: workflowLibraryQueryKeys.all });
    render(
      <QueryProvider connection={connection}>
        <MemoryRouter initialEntries={["/workflows/bug_fix"]}>
          <Routes>
            <Route path="/workflows/:workflowId" element={<SessionProbe />} />
          </Routes>
        </MemoryRouter>
      </QueryProvider>,
    );

    await waitFor(() => expect(screen.getByLabelText("Session").textContent).toBe("bug_fix draft"));
    expect(screen.getByLabelText("Workflow name").textContent).toBe("Imported");
  });

  test("an autosave sends the draft time and the latest version that the editor read, and a reload keeps the session", async () => {
    const saves: WorkflowLibraryInputs["workflow_draft_save"][] = [];
    const connection = createTestClientConnection({
      client: {
        workflowDocumentGet: async () => ({ ...view(null), draftUpdatedAtMs: 40 }),
        workflowDraftSave: async (input: WorkflowLibraryInputs["workflow_draft_save"]) => {
          saves.push(input);
          return { workflowId: "bug_fix", draftUpdatedAtMs: 41 };
        },
      },
    });
    render(
      <QueryProvider connection={connection}>
        <MemoryRouter initialEntries={["/workflows/bug_fix"]}>
          <Routes>
            <Route path="/workflows/:workflowId" element={<SessionProbe />} />
          </Routes>
        </MemoryRouter>
      </QueryProvider>,
    );
    await waitFor(() => expect(openSession).not.toBeNull());
    const session = openSession!;

    await act(async () => {
      session.store.getState().change((document) => ({
        ...document,
        definition: { ...document.definition, label: "Bugs" },
      }));
      await session.store.getState().saveNow();
    });
    expect(
      saves.map(({ expectedDraftUpdatedAtMs, expectedLatestVersion }) => [
        expectedDraftUpdatedAtMs,
        expectedLatestVersion,
      ]),
    ).toEqual([[40, 11]]);
    expect(session.store.getState().draftUpdatedAtMs).toBe(41);

    await act(async () => session.sync.reloadLatest());
    expect(openSession).toBe(session);
    expect(session.store.getState().draftUpdatedAtMs).toBe(40);
  });
});
