import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { expect, jest, test } from "bun:test";
import type { WorkspaceSession, WorkspaceSessionArchivePreview } from "@openducktor/contracts";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { workspaceSessionArchivePreviewQueryOptions } from "@openducktor/frontend-core/queries/workspace-session-archive";
import { WorkspaceSessionArchiveDialog } from "./workspace-session-archive-dialog";

setupTestingLibraryFakeTimers();

const record = (): WorkspaceSession => ({
  runnerId: TEST_RUNNER_ID,
  id: "chat",
  runtimeKind: "codex",
  externalSessionId: null,
  executionTarget: {
    kind: "local_worktree",
    workingDirectory: "/worktrees/chat",
    branchName: "feature/chat",
    worktreeState: "present",
  },
  roleSnapshot: null,
  selectedModel: null,
  generatedTitle: null,
  manualTitle: "Worktree chat",
  targetBranch: null,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
});

test.each([false, true])(
  "archive keeps its choice and focus during refresh, shared=%s",
  async (shared) => {
    const refresh = Promise.withResolvers<WorkspaceSessionArchivePreview>();
    const preview: WorkspaceSessionArchivePreview = {
      branchName: "feature/chat",
      worktreeExists: true,
      hasUncommittedChanges: true,
      sharedWith: [],
      taskOwners: [],
    };
    let reads = 0;
    const requests: boolean[] = [];
    const connection = createTestClientConnection({
      client: {
        workspaceSessionArchivePreview: () =>
          ++reads === 1 ? Promise.resolve(preview) : refresh.promise,
      },
    });
    const view = render(
      <QueryProvider connection={connection}>
        <WorkspaceSessionArchiveDialog
          open
          workspaceId="test"
          record={record()}
          isArchiving={false}
          error={null}
          onArchive={(remove) => requests.push(remove)}
          onClose={() => {}}
        />
      </QueryProvider>,
    );
    try {
      const toggle = await view.findByRole("switch", { name: "Remove worktree and branch" });
      toggle.focus();
      await act(async () => {
        void connection.queryClient.invalidateQueries({
          queryKey: workspaceSessionArchivePreviewQueryOptions("test", "chat").queryKey,
        });
      });
      await waitFor(() => expect(reads).toBe(2));
      expect(view.queryByRole("switch") === toggle).toBe(true);
      expect(document.activeElement === toggle).toBe(true);
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      expect(view.getByText(/This worktree has local changes/)).toBeDefined();
      if (!shared) {
        fireEvent.click(toggle);
        expect(toggle.getAttribute("aria-checked")).toBe("false");
        expect(view.queryByText(/This worktree has local changes/)).toBeNull();
        expect(view.getByText("The worktree and its branch will stay on disk.")).toBeDefined();
      }
      expect(view.queryByRole("status")).toBeNull();
      expect(view.getByRole("dialog").getAttribute("aria-busy")).not.toBe("true");
      expect(view.getByText("Worktree chat")).toBeDefined();
      expect(view.getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(false);
      const submit = view.getByRole("button", { name: "Archive session" });
      expect(submit.hasAttribute("disabled")).toBe(true);
      fireEvent.submit(submit.closest("form")!);
      expect(requests).toEqual([]);
      await act(async () =>
        refresh.resolve({
          ...preview,
          sharedWith: shared
            ? [{ workspaceId: "test", sessionId: "child", title: "Child chat" }]
            : [],
        }),
      );
      await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      if (shared) {
        expect(
          view.getByText(/saved sessions need it for files or history: Child chat/),
        ).toBeDefined();
        expect(toggle.hasAttribute("disabled")).toBe(true);
      } else {
        expect(view.getByText("The worktree and its branch will stay on disk.")).toBeDefined();
      }
      fireEvent.click(submit);
      expect(requests).toEqual([false]);
    } finally {
      view.unmount();
      connection.queryClient.clear();
      refresh.resolve(preview);
      await connection.dispose();
    }
  },
);

test.each([false, true])(
  "removal stays enabled by default after the worktree check, dirty=%s",
  async (dirty) => {
    const requests: boolean[] = [];
    const preview = Promise.withResolvers<WorkspaceSessionArchivePreview>();
    const connection = createTestClientConnection({
      client: {
        workspaceSessionArchivePreview: () => preview.promise,
      },
    });
    const view = render(
      <QueryProvider connection={connection}>
        <WorkspaceSessionArchiveDialog
          open
          workspaceId="test"
          record={record()}
          isArchiving={false}
          error={null}
          onArchive={(remove) => requests.push(remove)}
          onClose={() => {}}
        />
      </QueryProvider>,
    );
    try {
      expect(view.getByRole("status")).toBeTruthy();
      expect(view.queryByRole("switch")).toBeNull();
      expect(view.queryByRole("button", { name: "Archive session" })).toBeNull();
      await act(async () => {
        preview.resolve({
          branchName: "feature/chat",
          worktreeExists: true,
          hasUncommittedChanges: dirty,
          sharedWith: [],
          taskOwners: [],
        });
      });
      await act(async () => {
        jest.advanceTimersByTime(499);
      });
      expect(view.getByRole("status")).toBeTruthy();
      expect(view.queryByRole("button", { name: "Archive session" })).toBeNull();

      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      const toggle = view.getByRole("switch", { name: "Remove worktree and branch" });
      expect(view.queryByRole("status")).toBeNull();
      const submit = view.getByRole("button", { name: "Archive session" });
      expect(submit.hasAttribute("disabled")).toBe(false);
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      expect(view.queryByText(/This worktree has local changes/) !== null).toBe(dirty);
      expect(view.getByText(/Commits that exist only on this branch/).textContent).toContain(
        "feature/chat",
      );
      expect(
        view.getByText(/Archiving stops this session and its side chats, subagents/),
      ).toBeTruthy();
      fireEvent.click(submit);
      expect(requests).toEqual([true]);
    } finally {
      view.unmount();
    }
  },
);

test("a second opening shows the loader and not the older worktree check", async () => {
  const second = Promise.withResolvers<WorkspaceSessionArchivePreview>();
  const preview: WorkspaceSessionArchivePreview = {
    branchName: "feature/chat",
    worktreeExists: true,
    hasUncommittedChanges: true,
    sharedWith: [],
    taskOwners: [],
  };
  let reads = 0;
  const connection = createTestClientConnection({
    client: {
      workspaceSessionArchivePreview: () =>
        ++reads === 1 ? Promise.resolve(preview) : second.promise,
    },
  });
  const opening = (key: string) => (
    <QueryProvider connection={connection}>
      <WorkspaceSessionArchiveDialog
        key={key}
        open
        workspaceId="test"
        record={record()}
        isArchiving={false}
        error={null}
        onArchive={() => {}}
        onClose={() => {}}
      />
    </QueryProvider>
  );
  const view = render(opening("first"));
  try {
    await view.findByRole("switch", { name: "Remove worktree and branch" });
    view.rerender(<QueryProvider connection={connection}>{null}</QueryProvider>);
    act(() => jest.advanceTimersByTime(1));
    view.rerender(opening("second"));
    expect(view.getByRole("status").textContent).toBe("Loading worktree details…");
    expect(view.queryByRole("switch")).toBeNull();
  } finally {
    view.unmount();
    second.resolve(preview);
    await connection.dispose();
  }
});

test("saved chat history disables worktree removal and still allows archive", async () => {
  const requests: boolean[] = [];
  const connection = createTestClientConnection({
    client: {
      workspaceSessionArchivePreview: async () => ({
        branchName: "feature/chat",
        worktreeExists: true,
        hasUncommittedChanges: false,
        sharedWith: [
          { workspaceId: "test", sessionId: "archived-child", title: "Archived child chat" },
        ],
        taskOwners: [],
      }),
    },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <WorkspaceSessionArchiveDialog
        open
        workspaceId="test"
        record={record()}
        isArchiving={false}
        error={null}
        onArchive={(remove) => requests.push(remove)}
        onClose={() => {}}
      />
    </QueryProvider>,
  );
  try {
    await waitFor(() =>
      expect(view.getByRole("dialog").getAttribute("aria-busy")).not.toBe("true"),
    );
    await view.findByText(
      "This worktree stays because these saved sessions need it for files or history: Archived child chat.",
    );
    const toggle = view.getByRole("switch", { name: "Remove worktree and branch" });
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    const submit = view.getByRole("button", { name: "Archive session" });
    expect(submit.hasAttribute("disabled")).toBe(false);
    fireEvent.click(submit);
    expect(requests).toEqual([false]);
  } finally {
    view.unmount();
  }
});

test("a task that needs the worktree disables its removal, names the task, and still allows archive", async () => {
  const requests: boolean[] = [];
  const connection = createTestClientConnection({
    client: {
      workspaceSessionArchivePreview: async () => ({
        branchName: "feature/chat",
        worktreeExists: true,
        hasUncommittedChanges: false,
        sharedWith: [],
        taskOwners: [{ workspaceId: "test", taskId: "task-7", title: "Fix login" }],
      }),
    },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <WorkspaceSessionArchiveDialog
        open
        workspaceId="test"
        record={record()}
        isArchiving={false}
        error={null}
        onArchive={(remove) => requests.push(remove)}
        onClose={() => {}}
      />
    </QueryProvider>,
  );
  try {
    await waitFor(() =>
      expect(view.getByRole("dialog").getAttribute("aria-busy")).not.toBe("true"),
    );
    await view.findByText("This worktree stays because these tasks need it: Fix login (task-7).");
    const toggle = view.getByRole("switch", { name: "Remove worktree and branch" });
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(view.getByRole("button", { name: "Archive session" }));
    expect(requests).toEqual([false]);
  } finally {
    view.unmount();
  }
});

test("turning removal off keeps Git resources and Cancel sends no archive request", async () => {
  const requests: boolean[] = [];
  let closed = 0;
  const connection = createTestClientConnection({
    client: {
      workspaceSessionArchivePreview: async () => ({
        branchName: "feature/chat",
        worktreeExists: true,
        hasUncommittedChanges: true,
        sharedWith: [],
        taskOwners: [],
      }),
    },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <WorkspaceSessionArchiveDialog
        open
        workspaceId="test"
        record={record()}
        isArchiving={false}
        error={null}
        onArchive={(remove) => requests.push(remove)}
        onClose={() => {
          closed += 1;
        }}
      />
    </QueryProvider>,
  );
  try {
    await waitFor(() =>
      expect(view.getByRole("dialog").getAttribute("aria-busy")).not.toBe("true"),
    );
    await view.findByText(/This worktree has local changes/);
    expect(view.getByText(/Archiving stops this session and its side chats/)).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    expect(closed).toBe(1);
    expect(requests).toEqual([]);
    fireEvent.click(view.getByRole("switch"));
    expect(view.queryByText(/This worktree has local changes/)).toBeNull();
    expect(view.getByText("The worktree and its branch will stay on disk.")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Archive session" }));
    expect(requests).toEqual([false]);
  } finally {
    view.unmount();
  }
});

test("a missing detached worktree can be archived without removal", async () => {
  const requests: boolean[] = [];
  const connection = createTestClientConnection({
    client: {
      workspaceSessionArchivePreview: async () => ({
        branchName: null,
        worktreeExists: false,
        hasUncommittedChanges: false,
        sharedWith: [],
        taskOwners: [],
      }),
    },
  });
  const imported = record();
  imported.externalSessionId = "native-detached";
  if (imported.executionTarget.kind !== "local_worktree") throw new Error("Expected worktree");
  imported.executionTarget.branchName = null;
  const view = render(
    <QueryProvider connection={connection}>
      <WorkspaceSessionArchiveDialog
        open
        workspaceId="test"
        record={imported}
        isArchiving={false}
        error={null}
        onArchive={(remove) => requests.push(remove)}
        onClose={() => {}}
      />
    </QueryProvider>,
  );
  try {
    await waitFor(() =>
      expect(view.getByRole("dialog").getAttribute("aria-busy")).not.toBe("true"),
    );
    await view.findByText(/No branch is attached/);
    const submit = view.getByRole("button", { name: "Archive session" });
    expect(submit.hasAttribute("disabled")).toBe(true);
    fireEvent.click(view.getByRole("switch", { name: "Remove worktree and branch" }));
    expect(
      view.getByText(/Restore the worktree at this path before restoring the session/),
    ).toBeTruthy();
    expect(submit.hasAttribute("disabled")).toBe(false);
    fireEvent.click(submit);
    expect(requests).toEqual([false]);
  } finally {
    view.unmount();
  }
});

test("a failed saved history check blocks removal but allows keeping the worktree", async () => {
  const requests: boolean[] = [];
  const connection = createTestClientConnection({
    client: {
      workspaceSessionArchivePreview: async () => {
        throw new Error("Cannot check saved chat history.");
      },
    },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <WorkspaceSessionArchiveDialog
        open
        workspaceId="test"
        record={record()}
        isArchiving={false}
        error={null}
        onArchive={(remove) => requests.push(remove)}
        onClose={() => {}}
      />
    </QueryProvider>,
  );
  try {
    await waitFor(() =>
      expect(view.getByRole("dialog").getAttribute("aria-busy")).not.toBe("true"),
    );
    await view.findByText("Cannot check saved chat history.");
    const toggle = view.getByRole("switch", { name: "Remove worktree and branch" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.hasAttribute("disabled")).toBe(false);
    const submit = view.getByRole("button", { name: "Archive session" });
    expect(submit.hasAttribute("disabled")).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    // An archive that keeps the worktree does not need the check, so its error goes.
    expect(view.queryByRole("alert")).toBeNull();
    expect(submit.hasAttribute("disabled")).toBe(false);
    fireEvent.click(submit);
    expect(requests).toEqual([false]);
  } finally {
    view.unmount();
  }
});

test("archive locks the full form and keeps its error and removal choice visible for retry", async () => {
  let closed = 0;
  const requests: boolean[] = [];
  const connection = createTestClientConnection({
    client: {
      workspaceSessionArchivePreview: async () => ({
        branchName: "feature/chat",
        worktreeExists: false,
        hasUncommittedChanges: false,
        sharedWith: [],
        taskOwners: [],
      }),
    },
  });
  const props = {
    workspaceId: "test",
    record: record(),
    onArchive: (remove: boolean) => requests.push(remove),
    onClose: () => {
      closed += 1;
    },
  };
  const view = render(
    <QueryProvider connection={connection}>
      <WorkspaceSessionArchiveDialog open {...props} isArchiving error={null} />
    </QueryProvider>,
  );
  try {
    await waitFor(() =>
      expect(view.getByRole("dialog").getAttribute("aria-busy")).not.toBe("true"),
    );
    await view.findByText(/worktree is already missing/);
    const toggle = view.getByRole("switch");
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(view.getByRole("button", { name: "Cancel" }).closest("fieldset")?.disabled).toBe(true);
    expect(view.getByRole("button", { name: "Archiving…" }).hasAttribute("disabled")).toBe(true);
    expect(view.queryByRole("button", { name: "Close" })).toBeNull();
    fireEvent.keyDown(toggle, { key: "Escape" });
    expect(closed).toBe(0);
    expect(requests).toEqual([]);
    view.rerender(
      <QueryProvider connection={connection}>
        <WorkspaceSessionArchiveDialog
          open
          {...props}
          isArchiving={false}
          error={new Error("Branch removal failed")}
        />
      </QueryProvider>,
    );
    expect(view.getByText("Branch removal failed")).toBeTruthy();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(view.getByRole("button", { name: "Archive session" }));
    expect(requests).toEqual([true]);
  } finally {
    view.unmount();
  }
});
