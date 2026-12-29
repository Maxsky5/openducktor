import { describe, expect, test } from "bun:test";
import { formatSessionLink } from "@openducktor/contracts";
import { ActiveWorkspaceContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  sessionDirectoryWorkspaceConnection,
  sessionEntryFixture,
} from "@openducktor/frontend-core/test-support/session-directory-fixtures";
import { render, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { MemoryRouter } from "react-router";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createMessageCardElement } from "./agent-chat-message-card-test-harness";
import { testWorkspaceRecordCheckouts } from "@openducktor/frontend-core/test-support/runner-fixture";

const ADDRESS = { workspaceId: "ws-1", kind: "workspace" as const, workspaceSessionId: "c-1" };
const LINK = formatSessionLink(ADDRESS);

const WORKSPACE = {
  workspaceId: "ws-1",
  workspaceName: "Repo",
  checkouts: testWorkspaceRecordCheckouts("/repo"),
};

/** Renders a call in a workspace whose directory knows the session of the call. */
const renderCard = (meta: ToolMeta) =>
  render(
    createElement(
      ActiveWorkspaceContext,
      { value: { activeWorkspace: WORKSPACE, setActiveWorkspace: () => {} } },
      createElement(
        TooltipProvider,
        null,
        createElement(
          MemoryRouter,
          null,
          createMessageCardElement({
            connection: sessionDirectoryWorkspaceConnection("ws-1", [
              sessionEntryFixture(ADDRESS, "Login decision"),
            ]),
            message: {
              id: `message-${meta.callId}`,
              role: "tool",
              content: `Tool ${meta.tool} ${meta.status}`,
              timestamp: "2026-12-06T10:00:00.000Z",
              meta,
            },
          }),
        ),
      ),
    ),
  );

describe("exchanges between agents", () => {
  test("shows a sent message as a message to its session with the start of its text and its delivery", async () => {
    const view = renderCard({
      kind: "tool",
      partId: "part-send",
      callId: "call-send",
      tool: "openducktor_odt_send_session_message",
      toolType: "workflow",
      status: "completed",
      input: { session: "chat:c-1", message: "Please **check** the build.", mode: "steer" },
      output: JSON.stringify({ sendId: "send-1", delivery: "steered" }),
    });

    const sent = view.getByTestId("agent-exchange-sent");
    expect(sent.textContent).toContain("Message to");
    await waitFor(() => expect(sent.textContent).toContain("Login decision"));
    expect(sent.textContent).toContain("Please check the build.");
    expect(
      view.getByRole("img", {
        name: "Steered. The message went into the current turn of the session.",
      }),
    ).toBeTruthy();
  });

  test("shows a running wait for a session that its input names by ID, without the ID", () => {
    const view = renderCard({
      kind: "tool",
      partId: "part-wait",
      callId: "call-wait",
      tool: "openducktor_odt_wait_session_reply",
      toolType: "generic",
      status: "running",
      input: { session: "chat:c-1", sendId: "send-1" },
    });

    expect(view.getByTestId("agent-exchange").textContent).not.toContain("chat:c-1");
    const reply = view.getByTestId("agent-exchange-reply").textContent;
    expect(reply).toContain("Waiting for");
    expect(reply).toContain("to reply");
    expect(view.getByRole("img", { name: "Waiting for a reply" })).toBeTruthy();
  });

  test("shows a reply without its message as the reply of its session", async () => {
    const view = renderCard({
      kind: "tool",
      partId: "part-wait",
      callId: "call-wait",
      tool: "openducktor_odt_wait_session_reply",
      toolType: "generic",
      status: "completed",
      input: { session: LINK, sendId: "send-1" },
      output: JSON.stringify({ status: "completed", reply: { text: "Use OAuth." } }),
    });

    expect(view.queryByTestId("agent-exchange-sent")).toBeNull();
    const reply = view.getByTestId("agent-exchange-reply");
    await waitFor(() => expect(reply.textContent).toContain("Login decision"));
    expect(reply.textContent).toContain("replied");
    expect(reply.textContent).toContain("Use OAuth.");
  });
});
