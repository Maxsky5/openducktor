import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import type { WorkspaceRecord, WorkspaceSession } from "@openducktor/contracts";
import { createWorkspaceRecordFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { type ReactElement, useState } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { QueryProvider } from "@/test-utils/query-provider";
import { createWorkspaceStateFixture } from "@/test-utils/shared-test-fixtures";
import { WorkspaceProviders } from "@/test-utils/workspace-providers";
import { designerChatClient, renderDesignerChat } from "./designer-chat-test-helpers";
import { WorkflowDesignerChat } from "./workflow-designer-chat";

const session = (
  id: string,
  title: string,
  overrides: Partial<WorkspaceSession> = {},
): WorkspaceSession => ({
  id,
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  externalSessionId: `native-${id}`,
  executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
  roleSnapshot: { id: "builtin:workflow-designer", name: "Workflow designer", systemPrompt: "" },
  selectedModel: null,
  generatedTitle: null,
  manualTitle: title,
  targetBranch: null,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
  ...overrides,
});

let setWorkspace: (workspace: WorkspaceRecord | null) => void = () => {};

/** The workspace state of the app. A test makes another workspace active, or none. */
function SwitchableWorkspace({ children }: { children: ReactElement }): ReactElement {
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceRecord | null>(null);
  setWorkspace = setActiveWorkspace;
  return (
    <WorkspaceProviders value={createWorkspaceStateFixture({ activeWorkspace })}>
      {children}
    </WorkspaceProviders>
  );
}

describe("WorkflowDesignerChat", () => {
  test("follows the active workspace, and asks for one while none is active", async () => {
    const listed: string[] = [];
    const connection = createTestClientConnection({
      client: {
        // The list stays loading, so the chat of each workspace shows its loading state.
        workspaceSessionListActive: (workspaceId: string) => {
          listed.push(workspaceId);
          return new Promise<WorkspaceSession[]>(() => {});
        },
      },
    });
    render(
      <QueryProvider connection={connection}>
        <MemoryRouter>
          <SwitchableWorkspace>
            <WorkflowDesignerChat isShown />
          </SwitchableWorkspace>
        </MemoryRouter>
      </QueryProvider>,
    );
    expect(screen.getByText("No workspace is selected")).toBeTruthy();

    act(() => setWorkspace(createWorkspaceRecordFixture({ workspaceId: "ws-1" })));
    expect(await screen.findByText("Loading sessions…")).toBeTruthy();

    act(() => setWorkspace(null));
    expect(screen.getByText("No workspace is selected")).toBeTruthy();

    act(() => setWorkspace(createWorkspaceRecordFixture({ workspaceId: "ws-2" })));
    expect(await screen.findByText("Loading sessions…")).toBeTruthy();
    expect(listed).toEqual(["ws-1", "ws-2"]);
  });
});

/** Shows the search part of the router URL. */
function SearchProbe() {
  return <span data-testid="search">{useLocation().search}</span>;
}

function OpenOtherWorkflow() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate("/workflows/other")}>
      Open other workflow
    </button>
  );
}

describe("WorkflowDesignerChat session switcher", () => {
  test("offers a new chat and each active designer session, and opens the chosen one", async () => {
    const connection = createTestClientConnection({
      client: {
        ...designerChatClient(),
        workspaceSessionListActive: async () => [
          session("s-1", "Add a QA state"),
          session("s-2", "Archived", { archivedAt: 2 }),
          session("s-3", "Custom role", {
            roleSnapshot: { id: "reviewer", name: "Workflow designer", systemPrompt: "" },
          }),
          session("s-4", "No role", { roleSnapshot: null }),
          session("s-5", "Explain the build"),
        ],
      },
    });
    const view = renderDesignerChat(connection, <SearchProbe />);
    try {
      const trigger = await screen.findByRole("button", {
        name: "Session: New chat. Open another session",
      });

      await act(async () => {
        fireEvent.click(trigger);
      });
      expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
        "New chat",
        "Add a QA state",
        "Explain the build",
      ]);
      await act(async () => {
        fireEvent.click(screen.getByRole("option", { name: "Explain the build" }));
      });

      expect(
        await screen.findByRole("button", {
          name: "Session: Explain the build. Open another session",
        }),
      ).toBeTruthy();
      expect(screen.getByTestId("search").textContent).toBe("?chat=s-5");
      const newChat = screen.getByRole("button", { name: "New chat" });
      expect(newChat.hasAttribute("disabled")).toBe(false);

      await act(async () => {
        fireEvent.click(newChat);
      });

      expect(
        await screen.findByRole("button", { name: "Session: New chat. Open another session" }),
      ).toBeTruthy();
      expect(screen.getByTestId("search").textContent).toBe("");
    } finally {
      view.unmount();
      await connection.dispose();
    }
  });

  test("opens the session that the URL names, as after a reload", async () => {
    const connection = createTestClientConnection({
      client: {
        ...designerChatClient(),
        workspaceSessionListActive: async () => [
          session("s-1", "Add a QA state"),
          session("s-5", "Explain the build"),
        ],
      },
    });
    const view = renderDesignerChat(
      connection,
      <>
        <SearchProbe />
        <OpenOtherWorkflow />
      </>,
      "/workflows/flow?chat=s-5",
    );
    try {
      expect(
        await screen.findByRole("button", {
          name: "Session: Explain the build. Open another session",
        }),
      ).toBeTruthy();

      // A link to another workflow has no session parameter. The chat keeps the session.
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Open other workflow" }));
      });
      expect(await screen.findByText("?chat=s-5")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Session: Explain the build. Open another session" }),
      ).toBeTruthy();
    } finally {
      view.unmount();
      await connection.dispose();
    }
  });
});
