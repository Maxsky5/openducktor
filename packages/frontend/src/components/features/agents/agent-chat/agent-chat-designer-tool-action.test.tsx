import { describe, expect, test } from "bun:test";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import {
  useEditorChatStore,
  workspaceChatOf,
} from "@/features/workflows/editor/chat/editor-chat-store";
import { DesignerToolOpenAction } from "./agent-chat-designer-tool-action";
import { ChatWorkspaceSessionContext } from "./agent-chat-workspace-session-context";

const edit: ToolMeta = {
  kind: "tool",
  partId: "part-1",
  callId: "call-1",
  tool: "openducktor_workflows_odt_edit_workflow_states",
  toolType: "generic",
  status: "completed",
  input: { workflowId: "flow" },
};

const SESSION = { workspaceId: "ws-1", sessionId: "session-1" };

/** The route and the chat of the editor, for the checks after a press. */
function Probe(): React.ReactElement {
  const { pathname } = useLocation();
  const store = useEditorChatStore();
  const state = store.getState();
  return (
    <output aria-label="Probe">
      {JSON.stringify({
        pathname,
        open: state.open,
        tab: state.tab,
        sessionId: workspaceChatOf(state, SESSION.workspaceId).sessionId,
      })}
    </output>
  );
}

const renderAt = (path: string, meta: ToolMeta = edit) => {
  const connection = createTestClientConnection();
  return render(
    <ClientConnectionProvider connection={connection}>
      <MemoryRouter initialEntries={[path]}>
        <ChatWorkspaceSessionContext value={SESSION}>
          <DesignerToolOpenAction meta={meta} />
          <Probe />
        </ChatWorkspaceSessionContext>
      </MemoryRouter>
    </ClientConnectionProvider>,
  );
};

const probe = () => JSON.parse(screen.getByLabelText("Probe").textContent ?? "");

describe("DesignerToolOpenAction", () => {
  test("opens the changed workflow with the session of the call in the editor chat", () => {
    renderAt("/sessions");

    fireEvent.click(screen.getByRole("button", { name: "Open workflow flow" }));

    expect(probe()).toEqual({
      pathname: "/workflows/flow",
      open: true,
      tab: "chat",
      sessionId: SESSION.sessionId,
    });
  });

  test("shows nothing in the editor of that workflow", () => {
    renderAt("/workflows/flow");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
