import { expect, test } from "bun:test";
import {
  appendWorkflowEditorContext,
  type WorkflowEditorChatContext,
  type WorkspaceSessionLaunchRequest,
  type WorkspaceSessionLaunchResult,
} from "@openducktor/contracts";
import { workspaceSessionQueryKeys } from "@openducktor/frontend-core/queries/workspace-sessions";
import { createStartupLiveSourceFake } from "@openducktor/frontend-core/test-support/startup-live-source-fake";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { useLayoutEffect } from "react";
import {
  DESIGNER_WORKSPACE,
  designerChatClient,
  renderDesignerChat,
} from "./designer-chat-test-helpers";
import { useEditorChat } from "./editor-chat-store";

const OPEN_WORKFLOW: WorkflowEditorChatContext = {
  workflowId: "bug-fix",
  name: "Bug fix",
  source: "custom",
  hasDraft: true,
  version: null,
};

/** The editor shows the Bug fix draft, so each message of the chat names it. */
function OpenBugFix(): null {
  const setOpenWorkflow = useEditorChat((state) => state.setOpenWorkflow);
  useLayoutEffect(() => setOpenWorkflow(OPEN_WORKFLOW), [setOpenWorkflow]);
  return null;
}

test("starts a Workflow designer session at the repository root with the open workflow", async () => {
  const requests: WorkspaceSessionLaunchRequest[] = [];
  let listReads = 0;
  const connection = createTestClientConnection({
    client: {
      ...designerChatClient(),
      workspaceSessionListActive: async () => {
        listReads += 1;
        if (listReads > 1) throw new Error("The host is offline.");
        return [];
      },
      // The launch stays open, so the chat stays on its first message.
      workspaceSessionLaunch: (request) => {
        requests.push(request);
        return new Promise<WorkspaceSessionLaunchResult>(() => {});
      },
    },
  });
  const live = createStartupLiveSourceFake(connection.queryClient);
  const view = renderDesignerChat(connection, <OpenBugFix />);
  try {
    expect(
      await screen.findByRole("button", { name: "Session: New chat. Open another session" }),
    ).toBeTruthy();
    const editor = await waitFor(() => {
      const found = view.container.querySelector("[data-composer-editor]");
      if (!(found instanceof HTMLElement)) throw new Error("Expected the composer editor.");
      expect(found.getAttribute("contenteditable")).toBe("true");
      return found;
    });
    await act(async () => {
      editor.textContent = "Add a QA state";
      fireEvent.input(editor);
    });
    const send = await screen.findByRole("button", { name: "Send message" });
    await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
    await act(async () => {
      fireEvent.click(send);
    });

    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toMatchObject({
      workspaceId: "ws-1",
      location: "local_repo_root",
      customAgentRoleId: "builtin:workflow-designer",
      runtimeKind: "codex",
      parts: [{ kind: "text", text: appendWorkflowEditorContext("Add a QA state", OPEN_WORKFLOW) }],
    });
    // The pending message shows only what the user wrote.
    expect(await screen.findByText("Add a QA state")).toBeTruthy();

    // A failed read of the session list keeps the chat that the list loaded.
    await act(async () => {
      await connection.queryClient.refetchQueries({
        queryKey: workspaceSessionQueryKeys.list(DESIGNER_WORKSPACE.workspaceId, false),
      });
      // The query observers get the result in a later task.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(listReads).toBe(2);
    expect(screen.getByText("Add a QA state")).toBeTruthy();
    expect(screen.queryByText(/Could not load the sessions/)).toBeNull();
  } finally {
    view.unmount();
    live.dispose();
    await connection.dispose();
  }
});
