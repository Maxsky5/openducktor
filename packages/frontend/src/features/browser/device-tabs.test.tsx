import { expect, test } from "bun:test";
import {
  type BrowserNavigation,
  type DevicePage,
  REMOTE_BROWSER_CAPABILITY,
  type RunnerSummary,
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
import { BrowserLayer } from "./browser-layer";
import { BrowserRuntimeProvider } from "./browser-runtime";
import { useBrowserPanelModel } from "./use-browser-panel-model";

const TAB_ID = browserTabIdFixture(1);
const DEV_URL = "http://localhost:3000/home";

/** One panel of a desktop window that shows the work of another runner. */
const renderPanel = async () => {
  const list = testRunnersList();
  const runner = list.runners[0]!;
  runner.capabilities.push(REMOTE_BROWSER_CAPABILITY);
  runner.kind = "remote";
  const { owner } = createBrowserTabSummaryFixture({});
  const calls: string[] = [];
  const pageStarts = Promise.withResolvers<void>();
  const navigations: BrowserNavigation[] = [];
  const surfaces: { tabId: string; visible: boolean }[] = [];
  let emit: (event: { tabId: string; page: DevicePage | null }) => void = () => {};
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      client: {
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
      portForwards: {
        preview: async (tabId, { url }) => {
          calls.push(`device ${tabId} ${url}`);
          await pageStarts.promise;
        },
        open: async () => {
          throw new Error("Unexpected system browser");
        },
        setServerAccess: async () => {},
        forgetRunner: async () => {},
      },
      devicePages: {
        subscribe: (listener) => {
          emit = listener;
          return () => {};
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
        }),
      },
    },
  });
  let model: ReturnType<typeof useBrowserPanelModel> = null;
  function Panel() {
    model = useBrowserPanelModel(owner, runner.runnerId);
    const tab = model?.tabs[0];
    if (!model || !tab) return null;
    const { tabId } = tab;
    return model.tabView({
      tab: { id: tabId, kind: "browser", entry: { id: tabId, kind: "browser", tabId }, tab },
      isShown: true,
      addressFocusRequest: 0,
    });
  }
  const view = render(
    withShellPlatform(
      <QueryProvider connection={connection}>
        <BrowserRuntimeProvider>
          <Panel />
          <BrowserLayer />
        </BrowserRuntimeProvider>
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
    emit: (page: DevicePage | null) => act(() => emit({ tabId: TAB_ID, page })),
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
  expect(surfaces.some((surface) => surface.tabId === TAB_ID)).toBe(true);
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
