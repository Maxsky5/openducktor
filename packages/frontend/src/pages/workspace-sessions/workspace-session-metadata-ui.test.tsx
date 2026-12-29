import { SessionNavigationTestProvider } from "@/components/layout/sidebar/session-navigation.test-provider";
import {
  SessionViewContext,
  SessionViewVisibilityBusContext,
  type SessionViewVisibilityBus,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { CommandPaletteRegistryProvider } from "@/features/command-palette/command-palette-registry";
import {
  type CommandPaletteRegistry,
  CommandPaletteRegistryContext,
} from "@/features/command-palette/command-palette-registry-context";
import { commandDefinition } from "@/features/shortcuts/catalogue";
import { resolvePageCommand } from "@/features/shortcuts/command-resolution";
import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, spyOn, test } from "bun:test";
import { toast } from "sonner";
import {
  settingsSnapshotSchema,
  type SystemOpenInToolId,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { act, use } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { WorkspaceSessionHistoryDialog } from "./workspace-session-history-dialog";
import { WorkspaceSessionHeader } from "./workspace-session-header";

setupTestingLibraryFakeTimers();

const record = (): WorkspaceSession => ({
  runnerId: TEST_RUNNER_ID,
  id: "session-1",
  runtimeKind: "codex",
  externalSessionId: "native-1",
  executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
  roleSnapshot: { id: "role", name: "Reviewer", systemPrompt: "Review the code." },
  selectedModel: null,
  generatedTitle: "Generated title",
  manualTitle: "My session",
  targetBranch: null,
  createdAt: 1000,
  updatedAt: 1000,
  archivedAt: null,
});

describe("Workspace Session metadata UI", () => {
  test.each([
    ["local_repo_root", "Reviewer"],
    ["local_worktree", null],
  ] as const)(
    "the top bar opens the %s directory and hides the path and role name",
    async (kind, roleName) => {
      const opened: Array<[string, SystemOpenInToolId]> = [];
      const session: WorkspaceSession = {
        ...record(),
        roleSnapshot: roleName ? record().roleSnapshot : null,
        executionTarget:
          kind === "local_repo_root"
            ? { kind, workingDirectory: "/old/repo" }
            : {
                kind,
                workingDirectory: "/repo/worktrees/chat",
                branchName: "chat",
                worktreeState: "present",
              },
      };
      const connection = createTestClientConnection({
        client: {
          workspaceGetSettingsSnapshot: async () =>
            settingsSnapshotSchema.parse({ theme: "light" }),
          systemListOpenInTools: async () => [
            { toolId: "finder", iconDataUrl: "data:image/png;base64,finder" },
          ],
          systemOpenDirectoryInTool: async (_runnerId, path, toolId) => {
            opened.push([path, toolId]);
          },
        },
      });
      const view = render(
        <QueryProvider connection={connection}>
          <WorkspaceSessionHeader
            workspace={{
              workspaceId: "A",
              workspaceName: "Workspace",
              checkouts: testWorkspaceRecordCheckouts("/repo"),
            }}
            record={session}
            repoActions={null}
            viewControls={null}
            onArchive={() => {}}
            isArchiving={false}
          />
        </QueryProvider>,
      );
      try {
        const target = kind === "local_repo_root" ? "repository root" : "workspace worktree";
        const open = await view.findByRole(
          "button",
          { name: `Open ${target} in Finder` },
          { timeout: 800 },
        );
        await waitFor(() => expect(open.hasAttribute("disabled")).toBe(false), { timeout: 800 });
        expect(open.closest("header")).toBe(
          view.getByRole("heading", { name: "My session" }).closest("header"),
        );
        const directory = session.executionTarget.workingDirectory;
        expect(open.closest("header")?.textContent).not.toContain(directory);
        expect(open.closest("header")?.textContent).not.toContain("Reviewer");
        fireEvent.click(open);
        await waitFor(() => expect(opened).toEqual([[directory, "finder"]]), { timeout: 800 });
      } finally {
        view.unmount();
      }
    },
  );

  test("the top bar shows the linked pull request only when the session has one", () => {
    const workspace = {
      workspaceId: "A",
      workspaceName: "Workspace",
      checkouts: testWorkspaceRecordCheckouts("/repo"),
    };
    const header = (session: WorkspaceSession) => (
      <QueryProvider connection={createTestClientConnection()}>
        <WorkspaceSessionHeader
          workspace={workspace}
          record={session}
          repoActions={null}
          viewControls={null}
          onArchive={() => {}}
          isArchiving={false}
        />
      </QueryProvider>
    );
    const view = render(header(record()));
    try {
      expect(view.queryByRole("button", { name: /^PR #/ })).toBeNull();
      view.rerender(
        header({
          ...record(),
          pullRequest: {
            providerId: "github",
            number: 42,
            url: "https://github.com/acme/widget/pull/42",
            state: "merged",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-02T00:00:00Z",
          },
        }),
      );
      expect(view.getByRole("button", { name: "PR #42" })).toBeTruthy();
    } finally {
      view.unmount();
    }
  });

  test("Cancel discards a rename without saving and returns focus to session actions", async () => {
    const saved: string[] = [];
    const connection = createTestClientConnection({
      client: {
        workspaceSessionRename: async (input) => {
          saved.push(input.manualTitle ?? "");
          return { ...record(), manualTitle: input.manualTitle };
        },
      },
    });
    const view = render(
      <QueryProvider connection={connection}>
        <WorkspaceSessionHeader
          repoActions={null}
          viewControls={null}
          onArchive={() => {}}
          isArchiving={false}
          workspace={{
            workspaceId: "A",
            workspaceName: "Workspace",
            checkouts: testWorkspaceRecordCheckouts("/repo"),
          }}
          record={record()}
        />
      </QueryProvider>,
    );
    try {
      const heading = view.getByRole("heading", { name: "My session" });
      fireEvent.click(heading);
      expect(view.queryByRole("textbox")).toBeNull();
      const actions = view.getByRole("button", { name: "Session actions" });
      fireEvent.click(actions);
      fireEvent.click(await view.findByRole("button", { name: "Rename" }, { timeout: 800 }));
      const title = await view.findByRole("textbox", { name: "Name" }, { timeout: 800 });
      await waitFor(() => expect(document.activeElement === title).toBe(true), { timeout: 800 });
      fireEvent.change(title, { target: { value: "Discard this" } });
      fireEvent.click(view.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(document.activeElement === actions).toBe(true), { timeout: 800 });
      expect(saved).toEqual([]);
      fireEvent.click(actions);
      fireEvent.click(await view.findByRole("button", { name: "Rename" }, { timeout: 800 }));
      expect(await view.findByDisplayValue("My session", {}, { timeout: 800 })).toBeTruthy();
    } finally {
      view.unmount();
    }
  });

  test("rename locks the form until Save completes and supports the generated title", async () => {
    const saved: string[] = [];
    let finish!: (session: WorkspaceSession) => void;
    const connection = createTestClientConnection({
      client: {
        workspaceSessionRename: (input) => {
          saved.push(input.manualTitle ?? "");
          return new Promise((resolve) => {
            finish = resolve;
          });
        },
      },
    });
    const view = render(
      <QueryProvider connection={connection}>
        <WorkspaceSessionHeader
          repoActions={null}
          viewControls={null}
          onArchive={() => {}}
          isArchiving={false}
          workspace={{
            workspaceId: "A",
            workspaceName: "Workspace",
            checkouts: testWorkspaceRecordCheckouts("/repo"),
          }}
          record={record()}
        />
      </QueryProvider>,
    );
    try {
      fireEvent.click(view.getByRole("button", { name: "Session actions" }));
      fireEvent.click(await view.findByRole("button", { name: "Rename" }, { timeout: 800 }));
      const title = await view.findByRole("textbox", { name: "Name" }, { timeout: 800 });
      fireEvent.change(title, { target: { value: "" } });
      await act(async () => {
        fireEvent.click(view.getByRole("button", { name: "Save" }));
      });
      expect(saved).toEqual([""]);
      const saving = await view.findByRole("button", { name: "Saving…" }, { timeout: 800 });
      expect(saving.hasAttribute("disabled")).toBe(true);
      expect(title.closest("fieldset")?.disabled).toBe(true);
      expect(view.getByRole("button", { name: "Cancel" }).closest("fieldset")?.disabled).toBe(true);
      fireEvent.click(saving);
      fireEvent.keyDown(title, { key: "Escape" });
      expect(view.getByRole("dialog", { name: "Rename session" })).toBeTruthy();
      expect(saved).toEqual([""]);
      await act(async () => {
        finish({ ...record(), manualTitle: null });
      });
      await waitFor(
        () => expect(view.queryByRole("dialog", { name: "Rename session" })).toBeNull(),
        {
          timeout: 800,
        },
      );
    } finally {
      view.unmount();
    }
  });

  test("History filters titles, roles, and paths without refetching and restores the filtered chat", async () => {
    let reads = 0;
    const restored: string[] = [];
    const first = { ...record(), archivedAt: 2000 };
    const second: WorkspaceSession = {
      ...record(),
      id: "session-2",
      manualTitle: "Build API",
      roleSnapshot: null,
      executionTarget: { kind: "local_repo_root", workingDirectory: "/other/project" },
      archivedAt: 3000,
    };
    const connection = createTestClientConnection({
      client: {
        workspaceSessionListArchived: async () => {
          reads += 1;
          return restored.includes(second.id) ? [first] : [first, second];
        },
        workspaceSessionRestore: async (input) => {
          restored.push(input.sessionId);
          return { ...second, archivedAt: null };
        },
      },
    });
    const view = render(
      <QueryProvider connection={connection}>
        <WorkspaceSessionHistoryDialog
          workspace={{
            workspaceId: "filter-test",
            workspaceName: "Workspace",
            checkouts: testWorkspaceRecordCheckouts("/repo"),
          }}
          onOpenSession={() => {}}
          onClose={() => {}}
        />
      </QueryProvider>,
    );
    try {
      await view.findByRole("button", { name: "Restore Build API" }, { timeout: 800 });
      const filter = view.getByRole("searchbox", { name: "Filter archived sessions" });
      fireEvent.change(filter, { target: { value: "  BUILD  " } });
      expect(view.queryByRole("button", { name: "Restore My session" })).toBeNull();
      expect(view.getByRole("button", { name: "Restore Build API" })).toBeTruthy();
      fireEvent.change(filter, { target: { value: "reviewer" } });
      expect(view.getByRole("button", { name: "Restore My session" })).toBeTruthy();
      expect(view.queryByRole("button", { name: "Restore Build API" })).toBeNull();
      fireEvent.change(filter, { target: { value: "unmatched" } });
      expect(view.getByText("No sessions match your filter.")).toBeTruthy();
      fireEvent.change(filter, { target: { value: "" } });
      expect(view.getByRole("button", { name: "Restore My session" })).toBeTruthy();
      fireEvent.change(filter, { target: { value: "/OTHER" } });
      expect(reads).toBe(1);
      fireEvent.click(view.getByRole("button", { name: "Restore Build API" }));
      await view.findByText("No sessions match your filter.", {}, { timeout: 800 });
      expect(restored).toEqual(["session-2"]);
      expect(reads).toBe(2);
    } finally {
      view.unmount();
    }
  });
  test("History is restore-only and disables restoration while the command is pending", async () => {
    const archived = { ...record(), archivedAt: 2000 };
    let archivedRecords = [archived];
    const requests: Array<{ workspaceId: string; sessionId: string }> = [];
    let finish!: (session: WorkspaceSession) => void;
    const connection = createTestClientConnection({
      client: {
        workspaceSessionListArchived: async () => archivedRecords,
        workspaceSessionRestore: (input) => {
          requests.push(input);
          return new Promise((resolve) => {
            finish = resolve;
          });
        },
      },
    });
    const view = render(
      <QueryProvider connection={connection}>
        <WorkspaceSessionHistoryDialog
          workspace={{
            workspaceId: "A",
            workspaceName: "Workspace",
            checkouts: testWorkspaceRecordCheckouts("/repo"),
          }}
          onOpenSession={() => {}}
          onClose={() => {}}
        />
      </QueryProvider>,
    );
    try {
      const restore = await view.findByRole(
        "button",
        { name: "Restore My session" },
        { timeout: 800 },
      );
      expect(view.getByRole("searchbox", { name: "Filter archived sessions" })).toBeTruthy();
      expect(view.queryByRole("link")).toBeNull();
      await act(async () => {
        fireEvent.click(restore);
      });
      await waitFor(() => expect(restore.hasAttribute("disabled")).toBe(true), { timeout: 800 });
      expect(requests).toEqual([{ workspaceId: "A", sessionId: "session-1" }]);
      await act(async () => {
        archivedRecords = [];
        finish(record());
      });
      await view.findByText("No archived sessions.", {}, { timeout: 800 });
      expect(view.getByRole("searchbox", { name: "Filter archived sessions" })).toBeTruthy();
    } finally {
      view.unmount();
    }
  });

  test("History keeps the archived row and reports a failed restore", async () => {
    let reads = 0;
    const failure = spyOn(toast, "error").mockReturnValue("failure");
    const connection = createTestClientConnection({
      client: {
        workspaceSessionListArchived: async () => {
          reads += 1;
          return [{ ...record(), archivedAt: 2000 }];
        },
        workspaceSessionRestore: async () => {
          throw new Error("Worktree directory is missing.");
        },
      },
    });
    const view = render(
      <QueryProvider connection={connection}>
        <WorkspaceSessionHistoryDialog
          workspace={{
            workspaceId: "A",
            workspaceName: "Workspace",
            checkouts: testWorkspaceRecordCheckouts("/repo"),
          }}
          onOpenSession={() => {}}
          onClose={() => {}}
        />
      </QueryProvider>,
    );
    try {
      fireEvent.click(
        await view.findByRole("button", { name: "Restore My session" }, { timeout: 800 }),
      );
      await waitFor(
        () =>
          expect(failure).toHaveBeenCalledWith('Could not restore "My session"', {
            description: "Worktree directory is missing.",
          }),
        { timeout: 800 },
      );
      expect(reads).toBe(1);
      expect(
        view.getByRole("button", { name: "Restore My session" }).hasAttribute("disabled"),
      ).toBe(false);
    } finally {
      failure.mockRestore();
      view.unmount();
    }
  });

  test("a failed rename retains the draft and permits a second save", async () => {
    const saved: string[] = [];
    const connection = createTestClientConnection({
      client: {
        workspaceSessionRename: async (input) => {
          saved.push(input.manualTitle ?? "");
          if (saved.length === 1) throw new Error("Database unavailable");
          return { ...record(), manualTitle: input.manualTitle };
        },
      },
    });
    const view = render(
      <QueryProvider connection={connection}>
        <WorkspaceSessionHeader
          repoActions={null}
          viewControls={null}
          onArchive={() => {}}
          isArchiving={false}
          workspace={{
            workspaceId: "A",
            workspaceName: "Workspace",
            checkouts: testWorkspaceRecordCheckouts("/repo"),
          }}
          record={record()}
        />
      </QueryProvider>,
    );
    try {
      expect(view.queryByRole("textbox", { name: "Session title" })).toBeNull();
      fireEvent.click(view.getByRole("button", { name: "Session actions" }));
      fireEvent.click(await view.findByRole("button", { name: "Rename" }, { timeout: 800 }));
      expect(
        await view.findByRole("dialog", { name: "Rename session" }, { timeout: 800 }),
      ).toBeTruthy();
      const title = view.getByRole("textbox", { name: "Name" });
      fireEvent.change(title, { target: { value: "Updated name" } });
      fireEvent.blur(title);
      expect(saved).toEqual([]);
      fireEvent.click(view.getByRole("button", { name: "Save" }));
      await view.findByText("Database unavailable", {}, { timeout: 800 });
      if (!(title instanceof HTMLInputElement)) throw new Error("Expected the title input.");
      expect(title.value).toBe("Updated name");
      fireEvent.click(view.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(saved).toEqual(["Updated name", "Updated name"]), {
        timeout: 800,
      });
      await waitFor(() => expect(view.queryByText("Database unavailable")).toBeNull(), {
        timeout: 800,
      });
      expect(view.queryByRole("dialog", { name: "Rename session" })).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("hiding the session view excludes header commands immediately even while SessionViewContext stays active", () => {
    let shown = true;
    const bus: SessionViewVisibilityBus = {
      isShown: () => shown,
      subscribeHide: () => () => {},
      subscribeShow: () => () => {},
    };
    let registry: CommandPaletteRegistry | null = null;
    function RegistryProbe(): null {
      registry = use(CommandPaletteRegistryContext);
      return null;
    }
    const view = render(
      <SessionNavigationTestProvider>
        <CommandPaletteRegistryProvider>
          <RegistryProbe />
          <SessionViewContext value={{ id: "view-1", isActive: true }}>
            <SessionViewVisibilityBusContext value={bus}>
              <WorkspaceSessionHeader
                repoActions={null}
                viewControls={null}
                onArchive={() => {}}
                isArchiving={false}
                workspace={{
                  workspaceId: "A",
                  workspaceName: "Workspace",
                  checkouts: testWorkspaceRecordCheckouts("/repo"),
                }}
                record={record()}
              />
            </SessionViewVisibilityBusContext>
          </SessionViewContext>
        </CommandPaletteRegistryProvider>
      </SessionNavigationTestProvider>,
    );
    try {
      const readRegistry = (): CommandPaletteRegistry => {
        if (!registry) throw new Error("Expected CommandPaletteRegistry.");
        return registry;
      };
      const unreadDef = commandDefinition("chat-unread");
      if (!unreadDef) throw new Error("Expected chat-unread command definition.");
      const ownerWhileShown = resolvePageCommand(
        readRegistry().pageCommands,
        unreadDef,
        document.body,
        { palette: false, typing: false },
      );
      expect(ownerWhileShown?.id).toBe("chat-unread");

      shown = false;
      const ownerWhileHidden = resolvePageCommand(
        readRegistry().pageCommands,
        unreadDef,
        document.body,
        { palette: false, typing: false },
      );
      expect(ownerWhileHidden).toBeNull();
    } finally {
      view.unmount();
    }
  });
});
