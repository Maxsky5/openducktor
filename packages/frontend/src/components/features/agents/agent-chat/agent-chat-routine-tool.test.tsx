import { afterEach, expect, test } from "bun:test";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { createRoutineToolViewFixture } from "@openducktor/frontend-core/test-support/routine-fixture";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { WorkspacePreviewTransitionGuardProvider } from "@/components/layout/workspace-preview-transition-guard";
import { QueryProvider } from "@/test-utils/query-provider";
import { createMessageCardElement } from "./agent-chat-message-card-test-harness";

afterEach(cleanup);

const routine = createRoutineToolViewFixture();

function Address() {
  const { pathname, search } = useLocation();
  return <output aria-label="Address">{`${pathname}${search}`}</output>;
}

const renderCall = (tool: string, result: Partial<ToolMeta>) =>
  render(
    <MemoryRouter initialEntries={["/sessions"]}>
      <QueryProvider>
        <WorkspacePreviewTransitionGuardProvider>
          {createMessageCardElement({
            message: {
              id: "message",
              role: "tool",
              content: "",
              timestamp: "2027-01-04T10:00:00.000Z",
              meta: {
                kind: "tool",
                partId: "part",
                callId: "call",
                tool,
                toolType: "generic",
                status: "completed",
                ...result,
              },
            },
          })}
          <Address />
        </WorkspacePreviewTransitionGuardProvider>
      </QueryProvider>
    </MemoryRouter>,
  );

test("the card of a created Routine opens it on the Routines page", () => {
  renderCall("odt_create_routine", { output: JSON.stringify({ routine }) });
  expect(screen.getByText("Every day at 08:00")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Open Routine Morning review" }));
  expect(screen.getByRole("status", { name: "Address" }).textContent).toBe(
    "/routines?workspace=repo&routine=routine-1",
  );
});

test("a rejected change shows its reason and no card", () => {
  renderCall("odt_update_routine", {
    status: "error",
    error: "The user rejected this change, so nothing changed.",
  });
  expect(screen.getByText(/The user rejected this change/)).toBeDefined();
  expect(screen.queryByRole("button", { name: /Open Routine/ })).toBeNull();
});
