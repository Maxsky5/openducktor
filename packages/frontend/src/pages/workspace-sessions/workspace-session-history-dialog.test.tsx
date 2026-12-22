import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import {
  type EffectiveRepoConfig,
  WORKSPACE_SESSION_ARCHIVE_LIMIT,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { createClientQueryClient } from "@openducktor/frontend-core/connection/client-query-client";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  updateWorkspaceSessionQueries,
  workspaceSessionQueryKeys,
} from "@openducktor/frontend-core/queries/workspace-sessions";
import { WorkspaceSessionHistoryDialog } from "./workspace-session-history-dialog";
import { effectiveRepoConfigFixture } from "@openducktor/frontend-core/test-support/repo-config-fixture";

setupTestingLibraryFakeTimers();

const archivedRecord = (index: number): WorkspaceSession => ({
  runnerId: TEST_RUNNER_ID,
  id: `session-${index}`,
  runtimeKind: "codex",
  externalSessionId: `native-${index}`,
  executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
  roleSnapshot: null,
  selectedModel: null,
  generatedTitle: `Chat ${index}`,
  manualTitle: null,
  targetBranch: null,
  createdAt: 1000,
  updatedAt: 1000,
  archivedAt: 2000 - index,
});

describe("Workspace Session archive refresh", () => {
  test.each([0, 1, "removed worktree"] as const)(
    "shows cached chats while optional restore settings load, records=%s",
    async (records) => {
      const config = Promise.withResolvers<EffectiveRepoConfig>();
      const branches = Promise.withResolvers<[]>();
      const connection = createTestClientConnection({
        client: {
          workspaceGetRepoConfig: () => config.promise,
          gitGetBranches: () => branches.promise,
        },
      });
      const count = records === "removed worktree" ? 1 : records;
      connection.queryClient.setQueryData(
        workspaceSessionQueryKeys.list("repo", true),
        Array.from({ length: count }, (_, i): WorkspaceSession => ({
          ...archivedRecord(i + 1),
          ...(records === "removed worktree" && {
            executionTarget: {
              kind: "local_worktree",
              workingDirectory: "/worktrees/archived",
              branchName: "archived",
              worktreeState: "removed",
            },
          }),
        })),
      );
      const view = render(
        <ClientConnectionProvider connection={connection}>
          <WorkspaceSessionHistoryDialog
            workspace={{
              workspaceId: "repo",
              workspaceName: "Workspace",
              checkout: testWorkspaceRecordCheckout("/repo"),
            }}
            onClose={() => {}}
          />
        </ClientConnectionProvider>,
      );
      try {
        expect(view.getByRole("dialog").hasAttribute("aria-busy")).toBe(false);
        expect(view.getByRole("searchbox")).toBeDefined();
        if (count) expect(view.getByRole("button", { name: "Restore Chat 1" })).toBeDefined();
      } finally {
        branches.resolve([]);
        config.resolve(
          effectiveRepoConfigFixture({
            branchPrefix: "odt",
          }),
        );
        view.unmount();
        await connection.dispose();
      }
    },
  );

  test("marks the session that a Session archived notification opens", async () => {
    const connection = createTestClientConnection();
    connection.queryClient.setQueryData(workspaceSessionQueryKeys.list("repo", true), [
      archivedRecord(1),
      archivedRecord(2),
    ]);
    const view = render(
      <ClientConnectionProvider connection={connection}>
        <WorkspaceSessionHistoryDialog
          workspace={{
            workspaceId: "repo",
            workspaceName: "Workspace",
            checkout: testWorkspaceRecordCheckout("/repo"),
          }}
          initialSessionId="session-2"
          onClose={() => {}}
        />
      </ClientConnectionProvider>,
    );
    try {
      const marked = view
        .getByRole("button", { name: "Restore Chat 2" })
        .closest("[data-session-marked]");
      expect(marked).not.toBeNull();
      expect(
        view.getByRole("button", { name: "Restore Chat 1" }).closest("[data-session-marked]"),
      ).toBeNull();
    } finally {
      view.unmount();
      await connection.dispose();
    }
  });

  // This full render flow loads 100 archive rows and waits for two restores and list refreshes.
  test("refills the bounded archive after each restore without invalidating other lists", async () => {
    const client = createClientQueryClient();
    let records = Array.from({ length: WORKSPACE_SESSION_ARCHIVE_LIMIT + 1 }, (_, index) =>
      archivedRecord(index + 1),
    );
    const other = [archivedRecord(500)];
    const activeKey = workspaceSessionQueryKeys.list("A", false);
    const otherKey = workspaceSessionQueryKeys.list("B", true);
    client.setQueryData(activeKey, []);
    client.setQueryData(otherKey, other);
    const reads: string[] = [];
    const connection = createTestClientConnection({
      queryClient: client,
      client: {
        workspaceSessionListArchived: async (workspaceId) => {
          reads.push(workspaceId);
          return records.slice(0, WORKSPACE_SESSION_ARCHIVE_LIMIT);
        },
        workspaceSessionRestore: async ({ sessionId }) => {
          const record = records.find((entry) => entry.id === sessionId);
          if (!record) throw new Error("Archived session not found.");
          records = records.filter((entry) => entry.id !== sessionId);
          const restored = { ...record, archivedAt: null };
          // The ordered metadata event can arrive before the mutation result.
          updateWorkspaceSessionQueries(client, "A", restored);
          return restored;
        },
      },
    });
    const view = render(
      <ClientConnectionProvider connection={connection}>
        <WorkspaceSessionHistoryDialog
          workspace={{
            workspaceId: "A",
            workspaceName: "Workspace",
            checkout: testWorkspaceRecordCheckout("/repo"),
          }}
          onClose={() => {}}
        />
      </ClientConnectionProvider>,
    );
    try {
      await view.findByRole("button", { name: "Restore Chat 1" }, { timeout: 800 });
      expect(view.getAllByRole("button", { name: /^Restore Chat / })).toHaveLength(100);
      expect(view.queryByRole("button", { name: "Restore Chat 101" })).toBeNull();
      fireEvent.click(view.getByRole("button", { name: "Restore Chat 1" }));
      await view.findByRole("button", { name: "Restore Chat 101" }, { timeout: 800 });
      expect(view.getAllByRole("button", { name: /^Restore Chat / })).toHaveLength(100);
      await waitFor(
        () =>
          expect(
            view.getByRole("button", { name: "Restore Chat 2" }).hasAttribute("disabled"),
          ).toBe(false),
        { timeout: 800 },
      );
      fireEvent.click(view.getByRole("button", { name: "Restore Chat 2" }));
      await waitFor(() => expect(reads).toEqual(["A", "A", "A"]), { timeout: 800 });
      expect(view.getAllByRole("button", { name: /^Restore Chat / })).toHaveLength(99);
      expect(
        client
          .getQueryData<WorkspaceSession[]>(activeKey)
          ?.map((entry) => entry.id)
          .sort(),
      ).toEqual(["session-1", "session-2"]);
      expect(client.getQueryState(activeKey)?.isInvalidated).toBe(false);
      expect(client.getQueryData<WorkspaceSession[]>(otherKey)).toEqual(other);
      expect(client.getQueryState(otherKey)?.isInvalidated).toBe(false);
    } finally {
      view.unmount();
      await connection.dispose();
    }
  }, 5_000);

  test.each([0, 1])(
    "waits for refresh and exposes refresh failure without a false empty state, remaining=%s",
    async (remaining) => {
      const client = createClientQueryClient();
      let records = Array.from({ length: remaining + 1 }, (_, index) => archivedRecord(index + 1));
      const refresh = Promise.withResolvers<WorkspaceSession[]>();
      let reads = 0;
      let restores = 0;
      const connection = createTestClientConnection({
        queryClient: client,
        client: {
          workspaceSessionListArchived: async () => {
            reads += 1;
            return reads === 2 ? refresh.promise : records;
          },
          workspaceSessionRestore: async () => {
            restores += 1;
            records = records.slice(1);
            return { ...archivedRecord(1), archivedAt: null };
          },
        },
      });
      const view = render(
        <ClientConnectionProvider connection={connection}>
          <WorkspaceSessionHistoryDialog
            workspace={{
              workspaceId: "A",
              workspaceName: "Workspace",
              checkout: testWorkspaceRecordCheckout("/repo"),
            }}
            onClose={() => {}}
          />
        </ClientConnectionProvider>,
      );
      try {
        fireEvent.click(
          await view.findByRole("button", { name: "Restore Chat 1" }, { timeout: 800 }),
        );
        await waitFor(() => expect(reads).toBe(2), { timeout: 800 });
        expect(view.getByRole("status").textContent).toBe("Loading archived sessions…");
        expect(view.queryByText("No archived sessions.")).toBeNull();
        if (remaining > 0) {
          expect(
            view.getByRole("button", { name: "Restore Chat 2" }).hasAttribute("disabled"),
          ).toBe(true);
          fireEvent.change(view.getByRole("searchbox"), { target: { value: "missing" } });
          expect(view.queryByText("No sessions match your filter.")).toBeNull();
        }
        await act(async () => refresh.reject(new Error("Archive refresh failed.")));
        await view.findByText("Archive refresh failed.", {}, { timeout: 800 });
        expect(view.queryByText("No archived sessions.")).toBeNull();
        expect(view.queryByText("No sessions match your filter.")).toBeNull();
        expect(reads).toBe(2);
        expect(restores).toBe(1);
        fireEvent.click(view.getByRole("button", { name: "Retry" }));
        await waitFor(
          () => expect(view.queryByText("Archive refresh failed.") === null).toBe(true),
          {
            timeout: 800,
          },
        );
        if (remaining === 0) {
          await view.findByText("No archived sessions.", {}, { timeout: 800 });
        } else {
          await view.findByText("No sessions match your filter.", {}, { timeout: 800 });
          fireEvent.change(view.getByRole("searchbox"), { target: { value: "" } });
          expect(
            view.getByRole("button", { name: "Restore Chat 2" }).hasAttribute("disabled"),
          ).toBe(false);
        }
        expect(reads).toBe(3);
        expect(restores).toBe(1);
      } finally {
        view.unmount();
        await connection.dispose();
      }
    },
  );
});

test("an archived chat with a removed worktree picks the target branch that restore uses", async () => {
  const removed: WorkspaceSession = {
    ...archivedRecord(1),
    executionTarget: {
      kind: "local_worktree",
      workingDirectory: "/worktrees/chat",
      branchName: "odt/chat",
      worktreeState: "removed",
    },
    targetBranch: { remote: "origin", branch: "release" },
  };
  const requests: unknown[] = [];
  const connection = createTestClientConnection({
    client: {
      workspaceSessionListArchived: async () => [removed],
      workspaceGetRepoConfig: async () =>
        effectiveRepoConfigFixture({
          workspaceId: "A",
          workspaceName: "A",
        }),
      gitGetBranches: async () => [
        { name: "main", isRemote: false, isCurrent: true },
        { name: "origin/release", isRemote: true, isCurrent: false },
      ],
      workspaceSessionSetTargetBranch: async (input) => {
        requests.push(input);
        return { ...removed, targetBranch: input.targetBranch };
      },
      workspaceSessionRestore: async () => {
        throw new Error("Target branch origin/release is unavailable.");
      },
    },
  });
  const view = render(
    <ClientConnectionProvider connection={connection}>
      <WorkspaceSessionHistoryDialog
        workspace={{
          workspaceId: "A",
          workspaceName: "Workspace",
          checkout: testWorkspaceRecordCheckout("/repo"),
        }}
        onClose={() => {}}
      />
    </ClientConnectionProvider>,
  );
  try {
    const selector = await view.findByRole(
      "button",
      { name: "Recreates worktree from origin/release" },
      { timeout: 800 },
    );
    expect(selector.textContent).toContain("origin/release");
    fireEvent.click(view.getByRole("button", { name: "Restore Chat 1" }));
    await view.findByText("Target branch origin/release is unavailable.", {}, { timeout: 800 });
    fireEvent.click(selector);
    fireEvent.click(await view.findByRole("option", { name: /^main/ }, { timeout: 800 }));
    await waitFor(() => expect(requests).toHaveLength(1), { timeout: 800 });
    expect(requests[0]).toEqual({
      workspaceId: "A",
      sessionId: removed.id,
      targetBranch: { branch: "main" },
    });
    await waitFor(() => expect(selector.textContent).toContain("main"), { timeout: 800 });
    expect(selector.textContent).not.toContain("origin/release");
    expect(view.queryByText("Target branch origin/release is unavailable.")).toBeNull();
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

test("lists archived children only under their parent and only restores the parent", async () => {
  const connection = createTestClientConnection({
    client: {
      workspaceSessionListArchived: async () => [archivedRecord(1)],
      sideChatsList: async () => [
        {
          id: "s",
          kind: "workspace_session",
          record: archivedRecord(2),
          readOnly: true,
          used: true,
          parent: {
            workspaceId: "repo",
            kind: "workspace_session",
            sessionId: "session-1",
          },
        },
      ],
    },
  });
  const view = render(
    <ClientConnectionProvider connection={connection}>
      <WorkspaceSessionHistoryDialog
        workspace={{
          workspaceId: "repo",
          workspaceName: "Project",
          checkout: testWorkspaceRecordCheckout(),
        }}
        onClose={() => {}}
      />
    </ClientConnectionProvider>,
  );
  try {
    fireEvent.click(await view.findByRole("button", { name: /^Side chats/ }));
    expect(view.getByRole("button", { name: /Archived.*Chat 2/ })).toBeDefined();
    expect(view.queryByRole("button", { name: "Restore Chat 2" })).toBeNull();
    expect(view.getByRole("button", { name: "Restore Chat 1" })).toBeDefined();
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
