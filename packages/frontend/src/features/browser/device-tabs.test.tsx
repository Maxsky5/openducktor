import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  BROWSER_TAB_LIMIT,
  type BrowserNavigation,
  type BrowserTabOwner,
  browserTabOwnerKey,
  type DevicePage,
  type DevicePageEvent,
  REMOTE_BROWSER_CAPABILITY,
  type RunnerSummary,
  type ShortcutActionId,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runner-keys";
import { testRunnersList } from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { createShellBridgeFixture, withShellPlatform } from "@/test-utils/focused-fixture";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  browserTabIdFixture,
  createBrowserTabSummaryFixture,
  createElectronBrowserBridgeFixture,
} from "@/test-utils/session-panel-fixtures";
import {
  browserEntryId,
  browserTabEntry,
  useSessionPanelLayoutStore,
} from "@/features/session-panels";
import type { SessionPanelLayoutStore } from "@/features/session-panels";
import { workspaceSessionQueryKeys } from "@openducktor/frontend-core/queries/workspace-sessions";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import { DeviceTabCoordinator } from "./device-tab-coordinator";
import { createDeviceTabs, useDeviceTabs } from "./device-tabs";
import { browserTabPanelOwner } from "./browser-tab-placement";
import { CommandPaletteRegistryProvider } from "@/features/command-palette/command-palette-registry";
import { CommandPaletteRegistryContext } from "@/features/command-palette/command-palette-registry-context";
import { type ContextType, use } from "react";
import { BrowserLayer } from "./browser-layer";
import { BrowserRuntimeProvider } from "./browser-runtime";
import { useBrowserPanelModel } from "./use-browser-panel-model";

const TAB_ID = browserTabIdFixture(1);

/** The test DOM has no layout, so each panel slot gets a size. */
let layout: { mockRestore(): void };
beforeEach(() => {
  layout = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(800, 100, 400, 600),
  );
});
afterEach(() => layout.mockRestore());
const DEV_URL = "http://localhost:3000/home";

/** One panel of a desktop window that shows the work of another runner. */
const renderPanel = async (
  owner: BrowserTabOwner = { kind: "task", workspaceId: "workspace-1", taskId: "task-1" },
) => {
  const list = testRunnersList();
  const runner = list.runners[0]!;
  runner.capabilities.push(REMOTE_BROWSER_CAPABILITY);
  runner.kind = "remote";
  const archived: WorkspaceSession[] = [];
  const calls: string[] = [];
  const pageStarts = Promise.withResolvers<void>();
  const navigations: BrowserNavigation[] = [];
  const surfaces: { tabId: string; visible: boolean }[] = [];
  let emit: (event: DevicePageEvent) => void = () => {};
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      client: {
        workspaceSessionListArchived: async () => archived,
        browserTabsList: async () => ({ tabs: [] }),
        browserStateRead: async () => ({ kind: "ready", engine: "chrome_for_testing" }),
        browserTabOpen: async ({ address }) => {
          calls.push(`runner ${address}`);
          return createBrowserTabSummaryFixture({});
        },
      },
    }),
  });
  connection.queryClient.setQueryData(runnerQueryKeys.list, list);
  const shell = createShellBridgeFixture({
    bridge: {
      browser: { surface: "frame", frames: null },
      openExternalUrl: async (url) => {
        calls.push(`system ${url}`);
      },
      portForwards: {
        open: async ({ url }) => {
          calls.push(`forward ${url}`);
          return { url: "http://forward.localhost/home", nameResolves: true };
        },
        setServerAccess: async () => {},
        forgetRunner: async () => {},
      },
      devicePages: {
        subscribe: (listener) => {
          emit = listener;
          return () => {};
        },
        open: async (tabId, { url }) => {
          calls.push(`device ${tabId} ${url}`);
          await pageStarts.promise;
        },
        navigate: async (_tabId, navigation) => {
          navigations.push(navigation);
        },
        close: async (tabId) => {
          calls.push(`close ${tabId}`);
        },
        view: createElectronBrowserBridgeFixture({
          setSurface: async ({ tabId, visible }) => {
            surfaces.push({ tabId, visible });
          },
          focusPage: async (tabId) => {
            calls.push(`focus ${tabId}`);
          },
        }),
      },
    },
  });
  let model: ReturnType<typeof useBrowserPanelModel> = null;
  function Panel() {
    model = useBrowserPanelModel(owner, runner.runnerId);
    const tab = model?.tabs[0] ?? null;
    const tabId = tab?.tabId ?? [...(model?.openingTabIds ?? [])][0];
    if (!model || !tabId) return null;
    return model.tabView({
      tab: { id: tabId, kind: "browser", entry: { id: tabId, kind: "browser", tabId }, tab },
      isShown: true,
      addressFocusRequest: 0,
    });
  }
  let layouts: SessionPanelLayoutStore | null = null;
  let registry: ContextType<typeof CommandPaletteRegistryContext> = null;
  function Coordinator() {
    registry = use(CommandPaletteRegistryContext);
    layouts = useSessionPanelLayoutStore();
    const deviceTabs = useDeviceTabs();
    return deviceTabs && <DeviceTabCoordinator deviceTabs={deviceTabs} />;
  }
  const view = render(
    withShellPlatform(
      <QueryProvider connection={connection}>
        <CommandPaletteRegistryProvider>
          <BrowserRuntimeProvider>
            <Coordinator />
            <Panel />
            <BrowserLayer />
          </BrowserRuntimeProvider>
        </CommandPaletteRegistryProvider>
      </QueryProvider>,
      shell,
    ),
  );
  await waitFor(() => expect(model?.isSynced).toBe(true));
  return {
    view,
    calls,
    navigations,
    surfaces,
    startPage: pageStarts.resolve,
    model: () => model!,
    setRunnerStatus: (status: RunnerSummary["status"]) => {
      const next = structuredClone(list);
      next.revision++;
      next.runners[0]!.status = status;
      act(() => void connection.queryClient.setQueryData(runnerQueryKeys.list, next));
    },
    layouts: () => layouts!,
    runCommand: (id: ShortcutActionId) =>
      act(async () => registry?.pageCommands.find((command) => command.id === id)?.run()),
    emit: (page: DevicePage | null) => act(() => emit({ tabId: TAB_ID, page })),
    /** The page of `TAB_ID` opens another page. */
    emitPopup: (tabId: string, url: string) =>
      act(() => emit({ tabId, page: page({ url }), openerTabId: TAB_ID })),
    archive: (session: WorkspaceSession) =>
      act(() =>
        connection.queryClient.setQueryData(
          workspaceSessionQueryKeys.list(owner.workspaceId, true),
          [session],
        ),
      ),
  };
};

const page = (change: Partial<DevicePage> = {}): DevicePage => ({
  url: DEV_URL,
  title: "Dev app",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: null,
  ...change,
});

test("a dev link of another runner renders on this computer, in a tab of the panel", async () => {
  const { view, calls, navigations, surfaces, startPage, model, emit, setRunnerStatus } =
    await renderPanel();

  let opened!: Promise<void>;
  act(() => {
    opened = model().openTab(TAB_ID, DEV_URL);
  });
  // The tab shows at once, and its page gets a place only after it exists.
  expect(model().tabs).toHaveLength(1);
  expect(surfaces).toEqual([]);
  startPage();
  await act(() => opened);
  expect(calls).toEqual([`device ${TAB_ID} ${DEV_URL}`]);
  expect(model().tabs.map((tab) => tab.tabId)).toEqual([TAB_ID]);
  // The layer places a native view for the tab. No live picture of the runner shows.
  await waitFor(() => expect(surfaces).toContainEqual({ tabId: TAB_ID, visible: true }));
  // A link leaves the keyboard where the user has it.
  expect(calls).toHaveLength(1);
  expect(view.container.querySelector("canvas")).toBeNull();

  const servedBy = () => view.queryByRole("img", { name: /^Served by|Offline$/ });
  expect(servedBy()?.getAttribute("aria-label")).toStartWith("Served by");
  // This computer loads another site itself, so the runner does not show.
  emit(page({ url: "https://example.com/" }));
  expect(servedBy()).toBeNull();

  emit(page({ canGoBack: true }));
  expect(model().tabs[0]?.title).toBe("Dev app");
  fireEvent.click(view.getByRole("button", { name: "Back" }));
  expect(navigations).toEqual([{ kind: "back" }]);

  emit(page({ error: { kind: "load_failed", url: DEV_URL, message: "Cannot load this page." } }));
  view.getByText("Cannot load this page.");

  setRunnerStatus("offline");
  await waitFor(() => expect(servedBy()?.getAttribute("aria-label")).toEndWith("Offline"));

  // The runner went away, so the page ended.
  emit(null);
  expect(model().tabs).toEqual([]);
});

test("a site link stays on the runner, and closing a device tab ends its page", async () => {
  const { calls, startPage, model } = await renderPanel();
  startPage();
  await act(() => model().openTab(TAB_ID, DEV_URL));
  await act(() => model().closeTab(TAB_ID));
  expect(model().tabs).toEqual([]);
  act(() => void model().openTab(browserTabIdFixture(2), "https://example.com/"));
  await waitFor(() =>
    expect(calls).toEqual([
      `device ${TAB_ID} ${DEV_URL}`,
      `close ${TAB_ID}`,
      "runner https://example.com/",
    ]),
  );
});

test("a page that opens another page gets a tab after its own tab, up to the tab limit", async () => {
  const { calls, startPage, model, layouts, emitPopup } = await renderPanel();
  startPage();
  await act(() => model().openTab(TAB_ID, DEV_URL));
  const { owner } = model().tabs[0]!;
  const panelOwner = browserTabPanelOwner(owner);
  act(() =>
    layouts().update(panelOwner, (layout) => ({
      ...layout,
      panels: { ...layout.panels, right: [browserTabEntry(TAB_ID)] },
    })),
  );

  emitPopup(browserTabIdFixture(2), "https://example.com/");
  expect(model().tabs[1]).toMatchObject({
    tabId: browserTabIdFixture(2),
    owner,
    openerTabId: TAB_ID,
    url: "https://example.com/",
  });
  expect(
    layouts()
      .read(panelOwner)
      .panels.right.map((entry) => entry.id),
  ).toEqual([TAB_ID, browserTabIdFixture(2)].map(browserEntryId));

  for (let id = 3; id <= BROWSER_TAB_LIMIT + 1; id += 1)
    emitPopup(browserTabIdFixture(id), DEV_URL);
  expect(model().tabs).toHaveLength(BROWSER_TAB_LIMIT);
  expect(calls.at(-1)).toBe(`close ${browserTabIdFixture(BROWSER_TAB_LIMIT + 1)}`);
});

test("archiving a session ends its device pages and keeps the pages of other sessions", async () => {
  const session = workspaceSessionRecord("session-1");
  const { calls, startPage, model, archive } = await renderPanel({
    kind: "workspace_session",
    workspaceId: "workspace-1",
    sessionId: session.id,
  });
  startPage();
  await act(() => model().openTab(TAB_ID, DEV_URL));

  archive({ ...session, id: "another-session", archivedAt: 1 });
  await act(async () => {});
  expect(model().tabs).toHaveLength(1);
  archive({ ...session, archivedAt: 1 });
  await waitFor(() => expect(model().tabs).toEqual([]));
  expect(calls.at(-1)).toBe(`close ${TAB_ID}`);
});

test("a page change of one owner leaves the tab list of another owner as it is", async () => {
  let emit: (event: DevicePageEvent) => void = () => {};
  const deviceTabs = createDeviceTabs(
    {
      subscribe: (listener) => {
        emit = listener;
        return () => {};
      },
      open: async () => {},
      navigate: async () => {},
      close: async () => {},
      view: createElectronBrowserBridgeFixture(),
    },
    "local",
  );
  deviceTabs.start({ onPage: () => {}, allowsPopup: () => true, onPopup: () => {} });
  const runner = testRunnersList().runners[0]!;
  const owners = ["task-1", "task-2"].map((taskId): BrowserTabOwner => ({
    kind: "task",
    workspaceId: "workspace-1",
    taskId,
  }));
  await Promise.all(
    owners.map((owner, index) =>
      deviceTabs.open(browserTabIdFixture(index + 1), owner, runner, DEV_URL),
    ),
  );
  const lists = () =>
    owners.map((owner) => deviceTabs.tabsOf(runner.runnerId, browserTabOwnerKey(owner)));
  const before = lists();
  emit({ tabId: TAB_ID, page: page({ title: "Changed" }) });
  const after = lists();
  expect(after[0]?.[0]?.title).toBe("Changed");
  expect(after[1]).toBe(before[1]!);
});

test("the system browser opens a page that failed through the runner, not on this computer", async () => {
  const { calls, startPage, model, emit, runCommand } = await renderPanel();
  startPage();
  await act(() => model().openTab(TAB_ID, DEV_URL));
  emit(page({ error: { kind: "load_failed", url: DEV_URL, message: "Cannot load this page." } }));
  await runCommand("browser-external");
  expect(calls.slice(1)).toEqual([`forward ${DEV_URL}`, "system http://forward.localhost/home"]);
});

test("an address of a new tab opens one page, also after a double Enter, and the page takes the keyboard", async () => {
  const { view, calls, startPage, surfaces, model } = await renderPanel();
  await act(() => model().openTab(TAB_ID, null));
  const address = view.getByPlaceholderText("Type a web address");
  fireEvent.change(address, { target: { value: DEV_URL } });
  fireEvent.keyDown(address, { key: "Enter" });
  fireEvent.keyDown(address, { key: "Enter" });
  startPage();
  await waitFor(() => expect(calls).toContain(`focus ${TAB_ID}`));
  expect(surfaces).toContainEqual({ tabId: TAB_ID, visible: true });
  expect(calls).toEqual([`device ${TAB_ID} ${DEV_URL}`, `focus ${TAB_ID}`]);
  expect(model().tabs.map((tab) => tab.tabId)).toEqual([TAB_ID]);
});
