import { expect, mock, test } from "bun:test";
import type { TaskWorktreeRestoreInput } from "@openducktor/contracts";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { AgentChatWorktreeNotice } from "./agent-chat-worktree-notice";

test("lets the user pick the branch to restore", async () => {
  const restore = mock(async (_input: TaskWorktreeRestoreInput) => {});
  const connection = createTestClientConnection({
    client: {
      taskWorktreeRestoreOptions: async () => [
        { kind: "remote", remote: "origin", branch: "topic" },
        { kind: "remote", remote: "backup", branch: "topic" },
      ],
      taskWorktreeRestore: restore,
    },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <AgentChatWorktreeNotice workspaceId="workspace" taskId="task" issue="missing" />
    </QueryProvider>,
  );
  try {
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    fireEvent.click(await screen.findByRole("radio", { name: "backup/topic" }));
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
    expect(restore.mock.calls[0]![0].source).toEqual({
      kind: "remote",
      remote: "backup",
      branch: "topic",
    });
  } finally {
    view.unmount();
    connection.queryClient.clear();
  }
});
