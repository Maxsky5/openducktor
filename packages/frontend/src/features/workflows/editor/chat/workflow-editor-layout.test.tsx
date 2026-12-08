import { describe, expect, test } from "bun:test";
import type { WorkflowDocumentView, WorkflowLibrary } from "@openducktor/contracts";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import type {
  HostConnection,
  WorkflowLibraryChangeListener,
} from "@openducktor/frontend-core/connection/host-connection";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { newWorkflowDocument } from "@openducktor/workflows";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { WorkspacePreviewTransitionGuardProvider } from "@/components/layout/workspace-preview-transition-guard";
import { WorkflowEditorPage } from "@/pages/workflows/workflow-editor-page";
import { QueryProvider } from "@/test-utils/query-provider";
import { createWorkspaceStateFixture } from "@/test-utils/shared-test-fixtures";
import { WorkspaceProviders } from "@/test-utils/workspace-providers";
import { useEditorChat } from "./editor-chat-store";
import { WorkflowEditorLayout } from "./workflow-editor-layout";

type ViewKind = "draft" | "published" | "version" | "builtin";

/** The host document of a route: a draft, a published workflow, one version, or built-in. */
const documentView = (
  workflowId: string,
  kind: ViewKind,
  label = `Flow ${workflowId}`,
): WorkflowDocumentView => ({
  workflowId,
  source: kind === "builtin" ? "builtin" : "custom",
  kind: kind === "draft" ? "draft" : "version",
  version: kind === "version" || kind === "published" ? 1 : null,
  latestVersion: kind === "builtin" || kind === "draft" ? null : 1,
  draftUpdatedAtMs: kind === "draft" ? 1 : null,
  document: newWorkflowDocument(workflowId, label),
});

/** The editable check reads each other published workflow from the catalog, so none has one. */
const library = (): WorkflowLibrary => ({
  workflows: ["alpha", "beta"].map((id) => ({
    id,
    name: `Flow ${id}`,
    states: [],
    transitionCount: 0,
    source: "custom" as const,
    latestVersion: null,
    draft: { problemCount: 0, warningCount: 0 },
    availability: { mode: "all" as const },
  })),
  roles: [],
  defaultWorkflowId: "alpha",
});

const connectionOf = (
  kindOf: (workflowId: string, version: number | undefined) => ViewKind,
  host: Partial<Omit<HostConnection, "client">> = {},
): ClientConnection =>
  createTestClientConnection({
    host: createTestHostConnection({
      ...host,
      client: {
        workflowDocumentGet: async ({ workflowId, version }) =>
          documentView(workflowId, kindOf(workflowId, version)),
        workflowLibraryList: async () => library(),
      },
    }),
  });

/** Shows the workflow that the chat names in each message. */
function OpenWorkflowProbe(): ReactElement {
  const openWorkflow = useEditorChat((state) => state.openWorkflow);
  return <output aria-label="Open workflow">{JSON.stringify(openWorkflow)}</output>;
}

const renderEditor = (path: string, connection: ClientConnection) => {
  const router = createMemoryRouter(
    [
      { path: "/workflows", element: <h1>Workflow list</h1> },
      {
        element: <WorkflowEditorLayout />,
        children: [
          { path: "/workflows/:workflowId", element: <WorkflowEditorPage /> },
          { path: "/workflows/:workflowId/versions/:version", element: <WorkflowEditorPage /> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryProvider connection={connection}>
      <WorkspaceProviders value={createWorkspaceStateFixture({ activeWorkspace: null })}>
        <WorkspacePreviewTransitionGuardProvider>
          <RouterProvider router={router} />
        </WorkspacePreviewTransitionGuardProvider>
        <OpenWorkflowProbe />
      </WorkspaceProviders>
    </QueryProvider>,
  );
  return router;
};

const draftOnly = (): ViewKind => "draft";
/** The toggle of the right panel, once the editor shows its header. */
const chatToggle = async () => {
  await screen.findByRole("link", { name: "Back to Workflows" });
  return screen.getByRole("button", { name: "Show right panel" });
};
const sidePanel = () => screen.getByRole("complementary", { name: "Chat and details" });
const openWorkflow = () => JSON.parse(screen.getByLabelText("Open workflow").textContent ?? "");
/** Opens the problem of the new workflow, which selects its Backlog state. */
const selectBacklog = async () => {
  fireEvent.click(await screen.findByRole("button", { name: /to check/ }));
  fireEvent.click(screen.getByRole("button", { name: /No transition leaves “Backlog”/ }));
};

describe("WorkflowEditorLayout", () => {
  test("goes back to the workflow list from the header", async () => {
    const router = renderEditor(
      "/workflows/alpha",
      connectionOf(() => "draft"),
    );
    await chatToggle();
    fireEvent.click(screen.getByRole("link", { name: "Back to Workflows" }));
    expect(await screen.findByRole("heading", { name: "Workflow list" })).toBeTruthy();
    expect(router.state.location.pathname).toBe("/workflows");
  });

  // The version page has its own route, so it needs its own row.
  test.each([
    ["a draft", "/workflows/alpha", "draft"],
    ["a read-only version", "/workflows/alpha/versions/1", "version"],
  ] as const)(
    "shows and hides the right panel from the header of %s",
    async (_name, path, kind) => {
      renderEditor(
        path,
        connectionOf(() => kind),
      );
      const toggle = await chatToggle();
      expect(toggle.getAttribute("aria-pressed")).toBe("false");

      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-pressed")).toBe("true");
      expect(toggle.getAttribute("aria-label")).toBe("Hide right panel");
      const chatTab = within(sidePanel()).getByRole("tab", { name: "Chat" });
      expect(chatTab.getAttribute("aria-selected")).toBe("true");
      // The element list stays open: each panel opens and closes on its own.
      expect(screen.getByRole("complementary", { name: "Workflow elements panel" })).toBeTruthy();

      fireEvent.click(toggle);
      expect(screen.queryByRole("complementary", { name: "Chat and details" })).toBeNull();
    },
  );

  test("a selection opens the details beside the canvas while the chat is closed", async () => {
    renderEditor("/workflows/alpha", connectionOf(draftOnly));

    await selectBacklog();

    expect(screen.getByRole("complementary", { name: "Details of the selection" })).toBeTruthy();
  });

  test("a selection keeps the chat open, and the Details tab shows the selected element", async () => {
    renderEditor("/workflows/alpha", connectionOf(draftOnly));
    fireEvent.click(await chatToggle());

    await selectBacklog();

    const chatTab = within(sidePanel()).getByRole("tab", { name: "Chat" });
    expect(chatTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("complementary", { name: "Details of the selection" })).toBeNull();

    fireEvent.mouseDown(within(sidePanel()).getByRole("tab", { name: "Details" }));

    const details = within(sidePanel()).getByRole("complementary", {
      name: "Details of the selection",
    });
    expect(within(details).getByRole("heading", { name: /Backlog/ })).toBeTruthy();

    fireEvent.mouseDown(chatTab);

    expect(chatTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "Hide right panel" })).toBeTruthy();
  });

  test("keeps the chat mounted across workflows and versions, and names the open one", async () => {
    const router = renderEditor(
      "/workflows/alpha",
      connectionOf((_id, version) => (version === undefined ? "draft" : "version")),
    );
    fireEvent.click(await chatToggle());
    const notice = await screen.findByText("No workspace is selected");
    await waitFor(() =>
      expect(openWorkflow()).toEqual({
        workflowId: "alpha",
        name: "Flow alpha",
        source: "custom",
        hasDraft: true,
        version: null,
      }),
    );

    await act(() => router.navigate("/workflows/beta/versions/1"));

    await screen.findByRole("heading", { name: "Flow beta" });
    expect(screen.getByText("No workspace is selected")).toBe(notice);
    expect(openWorkflow()).toEqual({
      workflowId: "beta",
      name: "Flow beta",
      source: "custom",
      hasDraft: false,
      version: 1,
    });
  });

  test("keeps the chat mounted while a host change reloads the draft", async () => {
    let listener: WorkflowLibraryChangeListener = () => {};
    let label = "Flow alpha";
    let updatedAt = 1;
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        subscribeWorkflowLibraryChanges: async (next) => {
          listener = next;
          return () => {};
        },
        client: {
          workflowDocumentGet: async ({ workflowId }) => ({
            ...documentView(workflowId, "draft", label),
            draftUpdatedAtMs: updatedAt,
          }),
          workflowLibraryList: async () => library(),
        },
      }),
    });
    renderEditor("/workflows/alpha", connection);
    fireEvent.click(await chatToggle());
    const notice = await screen.findByText("No workspace is selected");

    label = "Flow alpha with QA";
    updatedAt = 2;
    await act(async () => {
      await listener({ scope: "draft", workflowId: "alpha", draftUpdatedAtMs: updatedAt });
    });

    await screen.findByRole("heading", { name: "Flow alpha with QA" });
    expect(screen.getByText("No workspace is selected")).toBe(notice);
  });

  test("asks to update a host that cannot run the Workflow designer", async () => {
    renderEditor("/workflows/alpha", connectionOf(draftOnly, { hasCapability: () => false }));
    fireEvent.click(await chatToggle());

    expect(await screen.findByText("Update the host")).toBeTruthy();
  });
});
