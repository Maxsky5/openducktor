import { describe, expect, jest, test } from "bun:test";
import type { SessionDirectoryEntry } from "@openducktor/contracts";
import {
  sessionDirectoryWorkspaceConnection,
  sessionEntryFixture,
} from "@openducktor/frontend-core/test-support/session-directory-fixtures";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  waitForElementToBeRemoved,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryProvider } from "@/test-utils/query-provider";
import { AgentChatSessionChip } from "./agent-chat-session-chip";
import { SessionChipCardHost } from "./session-chip-card-host";
import { SESSION_CARD_CLOSE_DELAY_MS } from "./session-preview-popover";

const ADDRESS = {
  workspaceId: "ws-1",
  kind: "task" as const,
  taskId: "task-7",
  role: "build",
  externalSessionId: "ses-7",
};

const ENTRY: SessionDirectoryEntry = {
  ...sessionEntryFixture(ADDRESS, "Add the login page"),
  taskId: "task-7",
  role: "build",
  workingDirectory: "/worktrees/task-7",
  model: { providerId: "openai", modelId: "gpt-5", variant: "high" },
};

describe("session chip card", () => {
  test("opens after the pointer rests on a chip, with the role icon and every fact at once", async () => {
    let branchReads = 0;
    render(
      <QueryProvider
        connection={sessionDirectoryWorkspaceConnection("ws-1", [ENTRY], {
          gitGetCurrentBranch: async () => {
            branchReads += 1;
            return { name: "odt/task-7", detached: false };
          },
        })}
      >
        <MemoryRouter>
          <AgentChatSessionChip address={ADDRESS} title="Add the login page" />
          <SessionChipCardHost />
        </MemoryRouter>
      </QueryProvider>,
    );
    const chip = await screen.findByRole("button", { name: "Open session: Add the login page" });
    await waitFor(() => expect(chip.querySelector(".lucide-role-builder")).not.toBeNull());
    // A chip reads no branch until the pointer rests on it.
    expect(branchReads).toBe(0);

    fireEvent.pointerOver(chip, { pointerType: "mouse" });
    expect(screen.queryByTestId("session-hover-card")).toBeNull();

    const card = await screen.findByTestId("session-hover-card");
    expect(card.querySelector(".lucide-role-builder")).not.toBeNull();
    for (const fact of [
      "Add the login page",
      "task-7",
      "OpenDucktor",
      "gpt-5",
      "high",
      "odt/task-7",
    ])
      expect(card.textContent).toContain(fact);
    expect(branchReads).toBe(1);

    jest.useFakeTimers();
    try {
      fireEvent.pointerOut(chip, { pointerType: "mouse", relatedTarget: card });
      act(() => {
        jest.advanceTimersByTime(SESSION_CARD_CLOSE_DELAY_MS);
      });
      expect(card.isConnected).toBe(true);
    } finally {
      jest.useRealTimers();
    }

    fireEvent.pointerOut(card, { pointerType: "mouse", relatedTarget: document.body });
    await waitForElementToBeRemoved(card);
  });
});
