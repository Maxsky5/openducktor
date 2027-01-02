import { afterEach, expect, mock, test } from "bun:test";
import type { Routine } from "@openducktor/contracts";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  createRoutineFixture,
  createRoutineToolViewFixture,
} from "@openducktor/frontend-core/test-support/routine-fixture";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WorkspaceDialogsContext } from "@/components/layout/workspace-dialogs-context";
import { createWorkspaceStateFixture } from "@/test-utils/shared-test-fixtures";
import { WorkspaceProviders } from "@/test-utils/workspace-providers";
import { createMessageCardElement } from "./agent-chat-message-card-test-harness";

afterEach(cleanup);

const routine = createRoutineToolViewFixture();

const renderCall = (
  tool: string,
  result: Partial<ToolMeta>,
  routines: Routine[] = [createRoutineFixture()],
) => {
  let current = routines;
  const routineSetPaused = mock(async () => {
    const paused = createRoutineFixture({ state: "paused", nextRunAt: null });
    current = [paused];
    return paused;
  });
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      client: {
        routinesList: async () => current,
        routineRunsList: async () => [],
        routineHistoryList: async () => [],
        customAgentRoleList: async () => [],
        routineSetPaused,
      },
    }),
  });
  render(
    <MemoryRouter>
      <WorkspaceProviders value={createWorkspaceStateFixture({})}>
        <WorkspaceDialogsContext value={{ openWorkspaceDialog: () => {} }}>
          <TooltipProvider>
            {createMessageCardElement({
              connection,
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
          </TooltipProvider>
        </WorkspaceDialogsContext>
      </WorkspaceProviders>
    </MemoryRouter>,
  );
  return { routineSetPaused };
};
const created = { output: JSON.stringify({ routine }) };

test("the card of a created Routine shows its current state and opens its details in the chat", async () => {
  renderCall("odt_create_routine", created, [
    createRoutineFixture({ scheduleText: "Every day at 10:00" }),
  ]);
  expect(await screen.findByText("Every day at 10:00")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Open Routine Morning review" }));
  const details = await screen.findByRole("dialog");
  expect(within(details).getByText("This Routine has no run yet.")).toBeDefined();
});

test("the switch of the card pauses the Routine", async () => {
  const { routineSetPaused } = renderCall("odt_create_routine", created);
  fireEvent.click(await screen.findByRole("switch", { name: "Morning review is active" }));
  expect(await screen.findByText("Paused")).toBeDefined();
  expect(routineSetPaused).toHaveBeenCalledTimes(1);
});

test("the card of a deleted Routine keeps what the call saved, without controls", async () => {
  renderCall("odt_create_routine", created, []);
  expect(await screen.findByText("Deleted")).toBeDefined();
  expect(screen.getByText("Every day at 08:00")).toBeDefined();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("button", { name: /Open Routine/ })).toBeNull();
});

test("a rejected change shows its reason and no card", () => {
  renderCall("odt_update_routine", {
    status: "error",
    error: "The user rejected this change, so nothing changed.",
  });
  expect(screen.getByText(/The user rejected this change/)).toBeDefined();
  expect(screen.queryByRole("button", { name: /Open Routine/ })).toBeNull();
});
