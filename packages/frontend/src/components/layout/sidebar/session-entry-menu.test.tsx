import { expect, jest, mock, setSystemTime, test } from "bun:test";
import {
  REMOTE_SESSION_SNOOZE_CAPABILITY,
  type SessionSnoozeSet,
  type SessionSnoozeWake,
  type WorkspaceSession,
  type WorkspaceSessionArchiveInput,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { QueryClient, useQuery } from "@tanstack/react-query";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { createFeedbackFake } from "@openducktor/frontend-core/test-support/feedback-fake";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { fileTabRegistryOf } from "@/features/file-tabs/file-tab-registry";
import {
  FileTabsLeaveDialog,
  useFileTabsLeaveController,
  useFileTabsLeaveGuard,
} from "@/features/file-tabs/use-file-tabs-leave-controller";
import { editFileTab, startFileTabSave, endFileTabSave } from "@/test-utils/file-tab-edits";
import { useRef } from "react";
import { Link, MemoryRouter, useLocation } from "react-router";
import { WorkspacePreviewTransitionGuardProvider } from "@/components/layout/workspace-preview-transition-guard";
import { usePublishVisibleSessionTarget } from "@openducktor/frontend-core/sessions/navigation/visible-session-target";
import { buildSessionNavigationHref } from "@/features/session-navigation/sessions-route";
import { workspaceSessionIdentity } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import {
  workspaceSessionListQueryOptions,
  workspaceSessionQueryKeys,
} from "@openducktor/frontend-core/queries/workspace-sessions";
import type { SessionNavigationEntry } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { formatSessionWakeTime } from "@openducktor/frontend-core/sessions/navigation/session-snooze";
import { replaceNavigatorClipboard } from "@/test-utils/mock-clipboard";
import { SessionNavigationList } from "./session-navigation-list.test-view";
import { SessionNavigationRail } from "./session-navigation-rail";
import { SessionSelectionProvider } from "./session-selection-scope";
import { SessionNavigationTestProvider } from "./session-navigation.test-provider";
import {
  blockedTaskEntry,
  betaWorkspace,
  navigationModel,
  NOW,
  taskSessionEntry,
  workspaceSessionEntry,
} from "./session-navigation.test-support";

type Layout = "list" | "rail";
function MenuHarness({
  layout,
  entries,
  selected,
  onOpen,
}: {
  layout: Layout;
  entries: SessionNavigationEntry[];
  selected: SessionNavigationEntry | null;
  onOpen: (entry: SessionNavigationEntry) => void;
}) {
  const editor = useRef<HTMLInputElement>(null);
  const leave = useFileTabsLeaveController({ ownerKey: selected?.key ?? null, repoPath: null });
  useFileTabsLeaveGuard(leave);
  const records = useQuery({ ...workspaceSessionListQueryOptions("beta"), enabled: false });
  const visible = entries.flatMap((entry) => {
    if (entry.context.kind !== "workspace") return [entry];
    const id = entry.context.session.id;
    const record = records.data?.find((record) => record.id === id);
    return record
      ? [
          {
            ...entry,
            title: record.manualTitle ?? entry.title,
            context: { kind: "workspace" as const, session: record },
          },
        ]
      : [];
  });
  const current = visible.find((entry) => entry.key === selected?.key);
  usePublishVisibleSessionTarget(
    current?.target ?? null,
    current?.context.kind === "workspace"
      ? workspaceSessionIdentity(current.context.session)
      : null,
  );
  const location = useLocation();
  const List = layout === "list" ? SessionNavigationList : SessionNavigationRail;
  return (
    <>
      <input ref={editor} aria-label="File editor" />
      <FileTabsLeaveDialog
        dialog={leave.dialog}
        onShowFile={() => queueMicrotask(() => editor.current?.focus())}
      />
      <output aria-label="Current address">
        {location.pathname}
        {location.search}
      </output>
      <Link to="/kanban">Kanban</Link>
      <SessionSelectionProvider
        selection={{ entryKey: selected?.key ?? null, visibleKey: selected?.key ?? null }}
      >
        <List model={navigationModel({ recent: visible })} onOpen={onOpen} onRetry={() => {}} />
      </SessionSelectionProvider>
    </>
  );
}
const renderMenu = (
  layout: Layout,
  entries: SessionNavigationEntry[],
  selected: SessionNavigationEntry | null = null,
  hostClient: Partial<HostClient> = {},
  { snoozeSupported = true }: { snoozeSupported?: boolean } = {},
) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const feedback = createFeedbackFake();
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      client: hostClient,
      hasCapability: (capability) =>
        snoozeSupported || capability !== REMOTE_SESSION_SNOOZE_CAPABILITY,
    }),
    queryClient: client,
    feedback,
  });
  client.setQueryData(
    workspaceSessionQueryKeys.list("beta", false),
    entries.flatMap((entry) => (entry.context.kind === "workspace" ? [entry.context.session] : [])),
  );
  const onOpen = mock((_entry: SessionNavigationEntry) => {});
  const view = render(
    <MemoryRouter
      initialEntries={[
        selected
          ? buildSessionNavigationHref(selected.target)
          : "/sessions?workspace=alpha&kind=task",
      ]}
    >
      <WorkspacePreviewTransitionGuardProvider>
        <SessionNavigationTestProvider connection={connection}>
          <MenuHarness layout={layout} entries={entries} selected={selected} onOpen={onOpen} />
        </SessionNavigationTestProvider>
      </WorkspacePreviewTransitionGuardProvider>
    </MemoryRouter>,
  );
  return { ...view, client, onOpen, feedback, connection };
};
const openMenu = async (view: ReturnType<typeof renderMenu>, title: string) => {
  fireEvent.contextMenu(view.getByRole("button", { name: new RegExp(title) }), {
    button: 2,
    clientX: 20,
    clientY: 40,
  });
  return within(await view.findByRole("menu"));
};
const chatEntry = (id: string) => workspaceSessionEntry(id, { workspace: betaWorkspace });
const chatRecord = (entry: SessionNavigationEntry): WorkspaceSession => {
  if (entry.context.kind !== "workspace") throw new Error("Expected a workspace session");
  return entry.context.session;
};

const taskMenuEntries = () => {
  const entry = taskSessionEntry("same-id", { workspace: betaWorkspace });
  if (entry.target.kind !== "task_session") throw new Error("Expected task identity");
  entry.target.identity.workingDirectory = "/repos/beta/worktrees/exact";
  return { entry, other: taskSessionEntry("other") };
};

test.each(["list", "rail"] as const)(
  "%s context menu marks only its session as unread or read",
  async (layout) => {
    const { entry, other } = taskMenuEntries();
    const view = renderMenu(layout, [entry, other], entry);
    try {
      let menu = await openMenu(view, entry.title);
      expect(menu.queryByRole("menuitem", { name: "Rename session" })).toBeNull();
      expect(menu.queryByRole("menuitem", { name: "Archive session" })).toBeNull();
      expect(view.queryByRole("dialog") === null).toBe(true);
      fireEvent.click(menu.getByRole("menuitem", { name: "Mark as unread" }));
      const row = view.getByRole("button", { name: new RegExp(entry.title) });
      expect(within(row).getByRole("img", { name: "Unread session" })).toBeTruthy();
      expect(
        within(view.getByRole("button", { name: new RegExp(other.title) })).getByRole("img", {
          name: "Session read",
        }),
      ).toBeTruthy();
      fireEvent.click(row);
      expect(within(row).getByRole("img", { name: "Session read" })).toBeTruthy();
      menu = await openMenu(view, entry.title);
      fireEvent.click(menu.getByRole("menuitem", { name: "Mark as unread" }));
      fireEvent.keyDown(row, { key: "F10", shiftKey: true });
      menu = within(await view.findByRole("menu"));
      fireEvent.click(menu.getByRole("menuitem", { name: "Mark as read" }));
      expect(within(row).getByRole("img", { name: "Session read" })).toBeTruthy();
    } finally {
      view.unmount();
      view.client.clear();
    }
  },
);

test.each(["list", "rail"] as const)(
  "%s context menu copies the saved task identity without navigation",
  async (layout) => {
    const { entry, other } = taskMenuEntries();
    const copied: string[] = [];
    const restoreClipboard = replaceNavigatorClipboard(async (value) => {
      copied.push(value);
    });
    const view = renderMenu(layout, [entry, other], entry);
    try {
      const initialAddress = view.getByLabelText("Current address").textContent;
      let menu = await openMenu(view, entry.title);
      fireEvent.click(menu.getByRole("menuitem", { name: "Copy working directory" }));
      await waitFor(() => expect(copied).toEqual(["/repos/beta/worktrees/exact"]));
      menu = await openMenu(view, entry.title);
      fireEvent.click(menu.getByRole("menuitem", { name: "Copy external session ID" }));
      await waitFor(() => expect(copied).toEqual(["/repos/beta/worktrees/exact", "same-id"]));
      expect(view.onOpen).not.toHaveBeenCalled();
      expect(view.getByLabelText("Current address").textContent).toBe(initialAddress);
    } finally {
      view.unmount();
      view.client.clear();
      restoreClipboard();
    }
  },
);

test("workspace menu copies the external ID and renames in its own workspace without changing the page", async () => {
  const entry = chatEntry("saved-id");
  const record = chatRecord(entry);
  record.externalSessionId = "native-id";
  const renamed = { ...record, manualTitle: "Renamed chat" };
  const rename = mock(
    async (_input: { workspaceId: string; sessionId: string; manualTitle: string | null }) =>
      renamed,
  );
  const copied: string[] = [];
  const restoreClipboard = replaceNavigatorClipboard(async (value) => {
    copied.push(value);
  });
  const view = renderMenu("list", [entry], null, { workspaceSessionRename: rename });
  try {
    let menu = await openMenu(view, entry.title);
    fireEvent.click(menu.getByRole("menuitem", { name: "Copy external session ID" }));
    await waitFor(() => expect(copied).toEqual(["native-id"]));
    menu = await openMenu(view, entry.title);
    fireEvent.click(menu.getByRole("menuitem", { name: "Rename session" }));
    const dialog = within(await view.findByRole("dialog", { name: "Rename session" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Name" }), {
      target: { value: "Renamed chat" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    // Printing a DOM node on a failed poll can block the timer that closes the dialog.
    await waitFor(() => expect(view.queryByRole("dialog") === null).toBe(true));
    expect(rename).toHaveBeenCalledWith({
      workspaceId: "beta",
      sessionId: "saved-id",
      manualTitle: "Renamed chat",
    });
    expect(
      view.client.getQueryData<WorkspaceSession[]>(workspaceSessionQueryKeys.list("beta", false)),
    ).toEqual([renamed]);
    expect(view.getByRole("button", { name: /Renamed chat/ })).toBeTruthy();
    expect(view.onOpen).not.toHaveBeenCalled();
    expect(view.getByLabelText("Current address").textContent).toBe(
      "/sessions?workspace=alpha&kind=task",
    );
  } finally {
    view.unmount();
    view.client.clear();
    restoreClipboard();
  }
});

const clickRowArchive = (row: HTMLElement) => {
  fireEvent.click(within(row.closest("li")!).getByRole("button", { name: "Archive session" }));
};

const openRowArchive = (view: ReturnType<typeof renderMenu>, entry: SessionNavigationEntry) => {
  const row = view.getByRole("button", { name: new RegExp(entry.title) });
  fireEvent.pointerEnter(row, { pointerType: "mouse" });
  clickRowArchive(row);
  return view.findByRole("dialog", { name: "Archive session" });
};

const confirmRowArchive = async (
  view: ReturnType<typeof renderMenu>,
  entry: SessionNavigationEntry,
) => {
  const dialog = await openRowArchive(view, entry);
  fireEvent.click(within(dialog).getByRole("button", { name: "Archive session" }));
  await waitFor(() => expect(dialog.isConnected).toBe(false));
};

test.each(
  (["menu", "preview", "row"] as const).flatMap((source) =>
    (["background", "selected", "left"] as const).map((selection) => [source, selection] as const),
  ),
)(
  "archive from the sidebar %s submits in the background for selection %s",
  async (source, selection) => {
    const entry = chatEntry("archive");
    const remaining = chatEntry("keep");
    const record = chatRecord(entry);
    const done = Promise.withResolvers<WorkspaceSession>();
    const archive = mock((_input: WorkspaceSessionArchiveInput) => done.promise);
    const view = renderMenu("list", [entry, remaining], selection === "background" ? null : entry, {
      workspaceSessionArchive: archive,
    });
    const row = view.getByRole("button", { name: new RegExp(entry.title) });
    const openArchive = async () => {
      if (source === "row") {
        if (selection === "background") fireEvent.pointerEnter(row, { pointerType: "mouse" });
        else fireEvent.focus(row);
        clickRowArchive(row);
        expect(view.onOpen).not.toHaveBeenCalled();
      } else if (source === "menu") {
        const menu = await openMenu(view, entry.title);
        fireEvent.click(menu.getByRole("menuitem", { name: "Archive session" }));
      } else {
        fireEvent.focus(row);
        const preview = await view.findByRole("dialog", { name: entry.title });
        fireEvent.keyDown(row, { key: "ArrowRight" });
        const header = preview.querySelector("header");
        if (!header) throw new Error("Expected a preview header.");
        fireEvent.click(within(header).getByRole("button", { name: "Archive session" }));
      }
      const dialog = await view.findByRole("dialog", { name: "Archive session" });
      await waitFor(() =>
        expect(view.queryByRole("dialog", { name: entry.title }) === null).toBe(true),
      );
      return within(dialog);
    };
    try {
      let dialog = await openArchive();
      fireEvent.click(dialog.getByRole("button", { name: "Working folder" }));
      expect(dialog.getByText(record.executionTarget.workingDirectory)).toBeTruthy();
      expect(archive).not.toHaveBeenCalled();
      fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(view.queryByRole("dialog") === null).toBe(true));
      await waitFor(() => expect(document.activeElement === row).toBe(true));
      expect(archive).not.toHaveBeenCalled();
      dialog = await openArchive();
      fireEvent.click(dialog.getByRole("button", { name: "Archive session" }));
      await waitFor(() => expect(archive).toHaveBeenCalledTimes(1));
      expect(archive).toHaveBeenCalledWith(
        {
          workspaceId: "beta",
          sessionId: "archive",
          confirmStop: true,
          removeWorktree: false,
        },
        { operationId: expect.any(String) },
      );
      await waitFor(() =>
        expect(view.queryByRole("dialog", { name: "Archive session" })).toBeNull(),
      );
      if (selection === "left")
        fireEvent.click(view.getByRole("link", { name: "Kanban", hidden: true }));
      await act(async () => {
        view.client.setQueryData(workspaceSessionQueryKeys.list("beta", false), [
          chatRecord(remaining),
        ]);
      });
      await act(async () => done.resolve({ ...record, archivedAt: NOW }));
      await waitFor(
        () => {
          expect(view.queryByRole("dialog") === null).toBe(true);
          expect(row.isConnected).toBe(false);
        },
        { timeout: 800 },
      );
      expect(view.queryByRole("button", { name: /Chat archive/ })).toBeNull();
      expect(view.getByRole("button", { name: /Chat keep/ })).toBeTruthy();
      expect(view.getByLabelText("Current address").textContent).toBe(
        selection === "selected"
          ? "/sessions?workspace=beta&kind=workspace&session=archive"
          : selection === "left"
            ? "/kanban"
            : "/sessions?workspace=alpha&kind=task",
      );
    } finally {
      view.unmount();
      view.client.clear();
    }
  },
);

test("row confirmation closes before a file save ends and Keep editing cancels the archive", async () => {
  const entry = chatEntry("editing");
  const archive = mock(async () => chatRecord(entry));
  const view = renderMenu("list", [entry], entry, { workspaceSessionArchive: archive });
  const files = fileTabRegistryOf(view.connection);
  const file = { rootPath: "/repos/beta", relativePath: "file.ts" };
  try {
    const editor = view.getByRole("textbox", { name: "File editor" });
    const rowFocused = mock(() => {});
    view.getByRole("button", { name: /Chat editing/ }).addEventListener("focus", rowFocused);
    editFileTab(files, entry.key, file);
    startFileTabSave(files, entry.key, file);
    await confirmRowArchive(view, entry);
    expect(rowFocused).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
    act(() => endFileTabSave(files, entry.key, file, "failed"));
    fireEvent.click(await view.findByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(view.queryByRole("dialog") === null).toBe(true));
    await waitFor(() => expect(document.activeElement === editor).toBe(true));
    expect(rowFocused).not.toHaveBeenCalled();
    expect(files.hasUnsavedFiles(entry.key)).toBe(true);
    expect(archive).not.toHaveBeenCalled();
    expect(view.onOpen).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    view.client.clear();
  }
});

test("a deferred archive keeps its target and leaves a later confirmation open", async () => {
  const first = chatEntry("first");
  const second = chatEntry("second");
  const archive = mock(async (input: WorkspaceSessionArchiveInput) => ({
    ...chatRecord(first),
    id: input.sessionId,
    archivedAt: NOW,
  }));
  const view = renderMenu("list", [first, second], first, { workspaceSessionArchive: archive });
  const files = fileTabRegistryOf(view.connection);
  const file = { rootPath: "/repos/beta", relativePath: "file.ts" };
  try {
    startFileTabSave(files, first.key, file);
    await confirmRowArchive(view, first);
    await openRowArchive(view, second);
    expect(archive).not.toHaveBeenCalled();
    await act(async () => endFileTabSave(files, first.key, file, "saved"));
    await waitFor(() => expect(archive).toHaveBeenCalledTimes(1));
    expect(archive.mock.calls[0]?.[0].sessionId).toBe("first");
    const later = view.getByRole("dialog", { name: "Archive session" });
    expect(within(later).getByText(second.title)).toBeTruthy();
  } finally {
    view.unmount();
    view.client.clear();
  }
});

// A Wednesday morning on the device clock, so every snooze choice shows.
const SNOOZE_NOW = new Date(2026, 8, 30, 10, 0).getTime();
const TOMORROW_MORNING = new Date(2026, 9, 1, 9, 0).getTime();

/** Runs a test body on the fixed device clock of the snooze choices. */
const atSnoozeTime = async (body: () => Promise<void>) => {
  setSystemTime(SNOOZE_NOW);
  try {
    await body();
  } finally {
    setSystemTime();
  }
};

const openSnoozeChoices = async (view: ReturnType<typeof renderMenu>, title: string) => {
  const menu = await openMenu(view, title);
  fireEvent.click(menu.getByRole("menuitem", { name: "Snooze session" }));
  await waitFor(() => expect(view.getAllByRole("menu")).toHaveLength(2));
  const choices = view.getAllByRole("menu")[1];
  if (!choices) throw new Error("Expected the snooze choices.");
  return within(choices);
};

const draftEntry = (): SessionNavigationEntry => ({
  ...chatEntry("draft"),
  key: "workspace_session_draft:draft-1",
  target: { kind: "workspace_session_draft", workspaceId: "beta", draftId: "draft-1" },
  title: "Draft chat",
  chat: null,
  context: {
    kind: "workspace_draft",
    draftId: "draft-1",
    lifecycle: "untouched",
    isStarting: false,
    startupAttemptId: null,
  },
});

test.each([
  ["Tomorrow", TOMORROW_MORNING],
  ["Indefinitely", null],
] as const)("Snooze session %s sends its wake time to the host", async (choice, wakeAt) =>
  atSnoozeTime(async () => {
    const entry = chatEntry("snooze");
    const snoozeSet = mock(async (_input: SessionSnoozeSet) => undefined);
    const view = renderMenu("list", [entry], entry, { sessionSnoozeSet: snoozeSet });
    try {
      const choices = await openSnoozeChoices(view, entry.title);
      const items = choices.getAllByRole("menuitem");
      const at = (hours: number) =>
        formatSessionWakeTime(SNOOZE_NOW + hours * 3_600_000, SNOOZE_NOW);
      const morning = (day: number) =>
        formatSessionWakeTime(new Date(2026, 9, day, 9, 0).getTime(), SNOOZE_NOW);
      expect(items.map((item) => item.textContent)).toEqual([
        `1 hour${at(1)}`,
        `3 hours${at(3)}`,
        `This evening${at(8)}`,
        `Tomorrow${morning(1)}`,
        `Next week${morning(5)}`,
        "Indefinitely",
        "Custom…",
      ]);
      fireEvent.click(choices.getByRole("menuitem", { name: new RegExp(`^${choice}`) }));
      await waitFor(() => expect(snoozeSet).toHaveBeenCalledWith({ chat: entry.chat, wakeAt }));
      expect(view.queryByRole("menu")).toBeNull();
      expect(view.feedback.shown).toEqual([]);
      // The row moves only when the host event arrives, and opening a row never wakes it.
      expect(view.getByRole("button", { name: /Chat snooze/ }).getAttribute("aria-current")).toBe(
        "true",
      );
    } finally {
      view.unmount();
      view.client.clear();
    }
  }),
);

test("a failed snooze shows the host reason and keeps the row", async () => {
  const entry = chatEntry("fails");
  const snoozeSet = mock(async (_input: SessionSnoozeSet) => {
    throw new Error("The session is archived.");
  });
  const view = renderMenu("list", [entry], null, { sessionSnoozeSet: snoozeSet });
  try {
    const choices = await openSnoozeChoices(view, entry.title);
    fireEvent.click(choices.getByRole("menuitem", { name: /^1 hour/ }));
    await waitFor(() =>
      expect(view.feedback.shownOf("error")).toEqual([
        {
          kind: "error",
          message: "Could not snooze session",
          options: { description: "The session is archived." },
        },
      ]),
    );
    expect(view.getByRole("button", { name: /Chat fails/ })).toBeTruthy();
  } finally {
    view.unmount();
    view.client.clear();
  }
});

test("a session that needs you shows Snooze session as unavailable with its reason", async () => {
  const entry = taskSessionEntry("question", { workspace: betaWorkspace, attention: ["question"] });
  const view = renderMenu("list", [entry]);
  try {
    const menu = await openMenu(view, entry.title);
    const item = menu.getByRole("menuitem", { name: "Snooze session" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.getAttribute("aria-haspopup")).toBeNull();
    const reason = menu.getByText("Not available while the session needs you");
    expect(item.getAttribute("aria-describedby")).toBe(reason.id);
  } finally {
    view.unmount();
    view.client.clear();
  }
});

test("a snoozed session offers Wake session, which wakes it on the host", async () => {
  const entry = workspaceSessionEntry("sleeping", {
    workspace: betaWorkspace,
    snooze: { snoozedAt: NOW - 60_000, wakeAt: NOW + 3_600_000 },
  });
  const wake = mock(async (_input: SessionSnoozeWake) => undefined);
  const view = renderMenu("list", [entry], null, { sessionSnoozeWake: wake });
  try {
    const menu = await openMenu(view, entry.title);
    expect(menu.queryByRole("menuitem", { name: "Snooze session" })).toBeNull();
    const item = menu.getByRole("menuitem", { name: "Wake session" });
    // The item states when the session would wake on its own.
    const wakeTime = view.container.ownerDocument.getElementById(
      item.getAttribute("aria-describedby") ?? "",
    );
    expect(wakeTime?.textContent).toBe(
      `Snoozed until ${formatSessionWakeTime(NOW + 3_600_000, Date.now())}`,
    );
    fireEvent.click(item);
    await waitFor(() => expect(wake).toHaveBeenCalledWith({ chat: entry.chat }));
  } finally {
    view.unmount();
    view.client.clear();
  }
});

test.each([
  ["a host without session snoozes", () => chatEntry("old-host"), false, 1],
  ["a draft", draftEntry, true, 0],
  ["a blocked task without a saved session", () => blockedTaskEntry("blocked"), true, 0],
] as const)(
  "the menu of %s has no snooze action",
  async (_name, makeEntry, snoozeSupported, archiveCount) => {
    const entry = makeEntry();
    const view = renderMenu("list", [entry], null, {}, { snoozeSupported });
    try {
      fireEvent.pointerEnter(view.getByRole("button", { name: new RegExp(entry.title) }), {
        pointerType: "mouse",
      });
      expect(view.queryAllByRole("button", { name: "Archive session" })).toHaveLength(archiveCount);
      const menu = await openMenu(view, entry.title);
      expect(menu.queryByRole("menuitem", { name: /Snooze session|Wake session/ })).toBeNull();
    } finally {
      view.unmount();
      view.client.clear();
    }
  },
);

test("the snooze button of a row offers the same choices as its menu", async () => {
  const entry = chatEntry("hovered");
  const snoozeSet = mock(async (_input: SessionSnoozeSet) => undefined);
  const view = renderMenu("list", [entry], null, { sessionSnoozeSet: snoozeSet });
  try {
    const row = view.getByRole("button", { name: /Chat hovered/ });
    fireEvent.focus(row);
    fireEvent.keyDown(row, { key: "ArrowRight" });
    expect(row.getAttribute("aria-expanded")).toBe("true");
    fireEvent.pointerDown(
      within(row.closest("li")!).getByRole("button", { name: "Snooze session" }),
      {
        button: 0,
        ctrlKey: false,
      },
    );
    const menu = await view.findByRole("menu");
    jest.useFakeTimers();
    try {
      fireEvent.pointerEnter(menu, { pointerType: "mouse" });
      act(() => jest.advanceTimersByTime(300));
      expect(row.getAttribute("aria-expanded")).toBe("false");
    } finally {
      jest.useRealTimers();
    }
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Indefinitely" }));
    await waitFor(() => expect(snoozeSet).toHaveBeenCalledWith({ chat: entry.chat, wakeAt: null }));
  } finally {
    view.unmount();
    view.client.clear();
  }
});

test("the snooze button of a snoozed row wakes it, and a row that needs you has none", async () => {
  const sleeping = workspaceSessionEntry("sleeping", {
    workspace: betaWorkspace,
    snooze: { snoozedAt: NOW, wakeAt: null },
  });
  const asking = taskSessionEntry("asking", { workspace: betaWorkspace, attention: ["question"] });
  const wake = mock(async (_input: SessionSnoozeWake) => undefined);
  const view = renderMenu("list", [sleeping, asking], null, { sessionSnoozeWake: wake });
  try {
    const row = view.getByRole("button", { name: /Task asking/ });
    fireEvent.focus(row);
    expect(view.queryAllByRole("button", { name: "Snooze session" })).toHaveLength(0);
    fireEvent.keyDown(row, { key: "ArrowRight" });
    expect(row.getAttribute("aria-expanded")).toBe("true");
    fireEvent.pointerEnter(view.getByRole("button", { name: /Chat sleeping/ }), {
      pointerType: "mouse",
    });
    fireEvent.click(view.getByRole("button", { name: "Wake session" }));
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(wake).toHaveBeenCalledWith({ chat: sleeping.chat }));
  } finally {
    view.unmount();
    view.client.clear();
  }
});

test("Custom keeps its values and shows the reason until the host accepts a future time", async () =>
  atSnoozeTime(async () => {
    const entry = chatEntry("custom");
    const snoozeSet = mock(async (_input: SessionSnoozeSet) => undefined);
    snoozeSet.mockImplementationOnce(async () => {
      throw new Error("The session is archived.");
    });
    const view = renderMenu("list", [entry], null, { sessionSnoozeSet: snoozeSet });
    try {
      const choices = await openSnoozeChoices(view, entry.title);
      fireEvent.click(choices.getByRole("menuitem", { name: "Custom…" }));
      const dialog = within(await view.findByRole("dialog", { name: "Snooze session" }));
      const date = dialog.getByLabelText<HTMLInputElement>("Date");
      const time = dialog.getByLabelText<HTMLInputElement>("Time");
      expect([date.value, time.value]).toEqual(["2026-10-01", "09:00"]);
      // The dialog names the session and states when it wakes, in the slot of the reason.
      expect(dialog.getByText(entry.title)).toBeTruthy();
      expect(date.getAttribute("aria-describedby")).toBeTruthy();
      const status = view.container.ownerDocument.getElementById(
        date.getAttribute("aria-describedby") ?? "",
      );
      expect(status?.textContent).toMatch(/^Wakes .+, or earlier when it needs you\.$/);

      fireEvent.change(date, { target: { value: "2026-09-29" } });
      fireEvent.click(dialog.getByRole("button", { name: "Snooze" }));
      expect((await dialog.findByRole("alert")).textContent).toBe("Pick a time in the future.");
      expect(snoozeSet).not.toHaveBeenCalled();
      expect(date.value).toBe("2026-09-29");

      fireEvent.change(date, { target: { value: "2027-03-01" } });
      fireEvent.change(time, { target: { value: "14:30" } });
      fireEvent.click(dialog.getByRole("button", { name: "Snooze" }));
      await waitFor(() =>
        expect(dialog.getByRole("alert").textContent).toBe("The session is archived."),
      );
      expect([date.value, time.value]).toEqual(["2027-03-01", "14:30"]);
      expect(view.getByRole("dialog", { name: "Snooze session" })).toBeTruthy();

      fireEvent.click(dialog.getByRole("button", { name: "Snooze" }));
      await waitFor(() => expect(view.queryByRole("dialog") === null).toBe(true));
      const wakeAt = new Date(2027, 2, 1, 14, 30).getTime();
      expect(snoozeSet.mock.calls.map(([input]) => input.wakeAt)).toEqual([wakeAt, wakeAt]);
      expect(snoozeSet.mock.calls.every(([input]) => Bun.deepEquals(input.chat, entry.chat))).toBe(
        true,
      );
    } finally {
      view.unmount();
      view.client.clear();
    }
  }));
