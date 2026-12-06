import { expect, test } from "bun:test";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, Outlet, RouterProvider, useNavigate } from "react-router";
import { useFileTabRegistry } from "@/features/file-tabs/file-tab-registry";
import {
  useFileTabsLeaveController,
  useFileTabsLeaveGuard,
} from "@/features/file-tabs/use-file-tabs-leave-controller";
import { endFileTabSave, editFileTab, startFileTabSave } from "@/test-utils/file-tab-edits";
import { QueryProvider } from "@/test-utils/query-provider";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  useWorkspacePreviewTransitionGuard,
  WorkspacePreviewRouteGuard,
  WorkspacePreviewTransitionGuardProvider,
} from "./workspace-preview-transition-guard";

const OWNER_KEY = "chat";
const DRAFT_FILE = { rootPath: "/repo", relativePath: "draft.txt" };

/** A page whose file tab registers the leave guard, as the Sessions page does. */
function PreviewPage() {
  const { run } = useWorkspacePreviewTransitionGuard();
  const navigate = useNavigate();
  const registry = useFileTabRegistry();
  const leave = useFileTabsLeaveController({ ownerKey: OWNER_KEY, repoPath: "/repo" });
  useFileTabsLeaveGuard(leave);
  return (
    <div>
      <p>Chat preview</p>
      <button type="button" onClick={() => editFileTab(registry, OWNER_KEY, DRAFT_FILE)}>
        Make dirty
      </button>
      <button
        type="button"
        onClick={() => {
          editFileTab(registry, OWNER_KEY, DRAFT_FILE);
          startFileTabSave(registry, OWNER_KEY, DRAFT_FILE);
        }}
      >
        Start save
      </button>
      <button
        type="button"
        onClick={() => endFileTabSave(registry, OWNER_KEY, DRAFT_FILE, "saved")}
      >
        Finish save
      </button>
      <button
        type="button"
        onClick={() => endFileTabSave(registry, OWNER_KEY, DRAFT_FILE, "failed")}
      >
        Fail save
      </button>
      <button type="button" onClick={() => run(() => navigate("/kanban"))}>
        Open Kanban
      </button>
      {leave.dialog.open ? (
        <div role="dialog" aria-label="Unsaved edits">
          <button type="button" onClick={() => leave.dialog.onKeepEditing()}>
            Keep editing
          </button>
          <button type="button" onClick={leave.dialog.onDiscard}>
            Discard edits
          </button>
        </div>
      ) : null}
    </div>
  );
}

function renderHistoryExit(
  initialEntries = [
    "/kanban",
    "/sessions?workspace=w&kind=task&task=t-1",
    "/sessions?workspace=w&kind=workspace&session=chat-1",
  ],
) {
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: (
          <WorkspacePreviewTransitionGuardProvider>
            <WorkspacePreviewRouteGuard />
            <Outlet />
          </WorkspacePreviewTransitionGuardProvider>
        ),
        children: [
          { path: "sessions", element: <PreviewPage /> },
          { path: "kanban", element: <p>Kanban page</p> },
        ],
      },
    ],
    {
      initialEntries,
      initialIndex: initialEntries.length - 1,
    },
  );
  const view = render(
    <QueryProvider connection={createTestClientConnection()}>
      <RouterProvider router={router} useTransitions={false} />
    </QueryProvider>,
  );
  const goBack = () => act(() => router.navigate(-1));
  return { ...view, router, goBack };
}

test("history exit keeps a dirty preview when editing continues and leaves after discard", async () => {
  const view = renderHistoryExit();
  try {
    fireEvent.click(screen.getByRole("button", { name: "Make dirty" }));
    await view.goBack();
    await screen.findByRole("dialog", { name: "Unsaved edits" });
    expect(view.router.state.location.search).toBe("?workspace=w&kind=workspace&session=chat-1");

    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Unsaved edits" })).toBeNull());
    expect(view.router.state.location.search).toBe("?workspace=w&kind=workspace&session=chat-1");

    await view.goBack();
    await screen.findByRole("dialog", { name: "Unsaved edits" });
    fireEvent.click(screen.getByRole("button", { name: "Discard edits" }));
    await waitFor(() =>
      expect(view.router.state.location.search).toBe("?workspace=w&kind=task&task=t-1"),
    );
  } finally {
    view.unmount();
    view.router.dispose();
  }
});

test("a guarded click replaces a blocked history exit", async () => {
  const view = renderHistoryExit();
  try {
    fireEvent.click(screen.getByRole("button", { name: "Make dirty" }));
    await view.goBack();
    await screen.findByRole("dialog", { name: "Unsaved edits" });

    fireEvent.click(screen.getByRole("button", { name: "Open Kanban" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));

    await waitFor(() =>
      expect(
        [...view.router.state.blockers.values()].some((blocker) => blocker.state === "blocked"),
      ).toBe(false),
    );
    expect(view.router.state.location.search).toBe("?workspace=w&kind=workspace&session=chat-1");
    await view.goBack();
    await screen.findByRole("dialog", { name: "Unsaved edits" });
    fireEvent.click(screen.getByRole("button", { name: "Discard edits" }));
    await waitFor(() =>
      expect(view.router.state.location.search).toBe("?workspace=w&kind=task&task=t-1"),
    );
  } finally {
    view.unmount();
    view.router.dispose();
  }
});

test("history exit waits for a save before the preview can leave", async () => {
  const view = renderHistoryExit();
  try {
    fireEvent.click(screen.getByRole("button", { name: "Start save" }));
    await view.goBack();
    await waitFor(() =>
      expect(
        [...view.router.state.blockers.values()].some((blocker) => blocker.state === "blocked"),
      ).toBe(true),
    );
    expect(view.router.state.location.search).toBe("?workspace=w&kind=workspace&session=chat-1");
    expect(screen.getByText("Chat preview")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Finish save" }));
    await waitFor(() =>
      expect(view.router.state.location.search).toBe("?workspace=w&kind=task&task=t-1"),
    );
  } finally {
    view.unmount();
    view.router.dispose();
  }
}, 5_000);

test("a failed save returns the blocked history exit to the discard choice", async () => {
  const view = renderHistoryExit();
  try {
    fireEvent.click(screen.getByRole("button", { name: "Start save" }));
    await view.goBack();
    await waitFor(() =>
      expect(
        [...view.router.state.blockers.values()].some((blocker) => blocker.state === "blocked"),
      ).toBe(true),
    );
    expect(view.router.state.location.search).toBe("?workspace=w&kind=workspace&session=chat-1");

    fireEvent.click(screen.getByRole("button", { name: "Fail save" }));
    await screen.findByRole("dialog", { name: "Unsaved edits" });
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(view.router.state.location.search).toBe("?workspace=w&kind=workspace&session=chat-1");
    expect(screen.getByText("Chat preview")).toBeTruthy();
  } finally {
    view.unmount();
    view.router.dispose();
  }
});

test("history exit from the Sessions page to another page also asks first", async () => {
  const view = renderHistoryExit(["/kanban", "/sessions?workspace=w&kind=task&task=t-1"]);
  try {
    fireEvent.click(screen.getByRole("button", { name: "Make dirty" }));
    await view.goBack();
    await screen.findByRole("dialog", { name: "Unsaved edits" });
    expect(view.router.state.location.pathname).toBe("/sessions");
    fireEvent.click(screen.getByRole("button", { name: "Discard edits" }));
    await screen.findByText("Kanban page");
  } finally {
    view.unmount();
    view.router.dispose();
  }
});
