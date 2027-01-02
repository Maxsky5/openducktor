import { useBrowserPanelModel } from "./use-browser-panel-model";
import { expect, test } from "bun:test";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { createBrowserViewStreams } from "@openducktor/frontend-core/test-support/browser-view-streams";
import { REMOTE_BROWSER_CAPABILITY } from "@openducktor/contracts";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runner-keys";
import { testRunnersList } from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { createShellBridgeFixture, withShellPlatform } from "@/test-utils/focused-fixture";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  createBrowserTabSummaryFixture,
  createElectronBrowserBridgeFixture,
} from "@/test-utils/session-panel-fixtures";
import { registerInAppLinkTarget } from "@/lib/link-open";
import { useEffect } from "react";
import { BrowserRuntimeProvider, BrowserRuntimeScope, useBrowserRunners } from "./browser-runtime";
import { BrowserTabContent } from "./browser-tab-content";

function RemoteTab({ tab }: { tab: ReturnType<typeof createBrowserTabSummaryFixture> }) {
  const runtime = useBrowserRunners().get(tab.runnerId);
  return runtime ? (
    <BrowserRuntimeScope runtime={runtime}>
      <BrowserTabContent tab={tab} isShown addressFocusRequest={0} />
    </BrowserRuntimeScope>
  ) : null;
}

test("the picker survives a dialog and resets when a new runner instance replaces the view", async () => {
  const tab = createBrowserTabSummaryFixture({ page: "host" });
  const list = testRunnersList();
  list.runners[0]!.capabilities.push(REMOTE_BROWSER_CAPABILITY);
  const { connectRunnerStream, streams, input } = createBrowserViewStreams();
  const host = createTestHostConnection({
    client: {
      browserTabsList: async () => ({ tabs: [tab] }),
      browserStateRead: async () => ({ kind: "ready", engine: "chrome_for_testing" }),
    },
    connectRunnerStream,
  });
  const connection = createTestClientConnection({ host });
  connection.queryClient.setQueryData(runnerQueryKeys.list, list);
  const shell = createShellBridgeFixture({
    bridge: { browser: { surface: "frame", frames: null } },
  });
  const { getByRole, container } = render(
    withShellPlatform(
      <QueryProvider connection={connection}>
        <BrowserRuntimeProvider>
          <RemoteTab tab={tab} />
        </BrowserRuntimeProvider>
      </QueryProvider>,
      shell,
    ),
  );
  const picker = () => getByRole("button", { name: "Annotate" });
  const keyboard = getByRole("textbox", { name: /Live page keyboard/ });
  const original = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  Object.defineProperty(container.querySelector("canvas")!, "getContext", {
    value: () => ({ transferFromImageBitmap() {} }),
  });
  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true,
    value: async () => ({ width: 800, height: 500, close() {} }),
  });
  try {
    await waitFor(() => expect(streams).toHaveLength(1));
    const stream = streams[0]!;
    const pageState = (acceptsInput: boolean) =>
      stream.send({ type: "page_state", acceptsInput, cursor: "text", editable: true });
    act(() => {
      stream.admit();
      pageState(true);
    });
    expect(keyboard.hasAttribute("disabled")).toBe(true);
    act(() => {
      for (const pictureId of [1, 2, 3]) {
        stream.send({ type: "picture", pictureId, width: 800, height: 500 }, new Uint8Array([255]));
      }
    });
    await waitFor(() =>
      expect(input.filter((message) => message.type === "picture_shown")).toEqual([
        { type: "picture_shown", pictureId: 1 },
        { type: "picture_shown", pictureId: 3 },
      ]),
    );
    expect(keyboard.hasAttribute("disabled")).toBe(false);
    fireEvent.click(picker());
    act(() => pageState(false));
    expect(keyboard.hasAttribute("disabled")).toBe(true);
    expect(picker().getAttribute("aria-pressed")).toBe("true");
    act(() => pageState(true));
    expect(picker().getAttribute("aria-pressed")).toBe("true");
    const replacement = structuredClone(list);
    replacement.revision++;
    replacement.runners[0]!.instanceId = "second";
    connection.queryClient.setQueryData(runnerQueryKeys.list, replacement);
    await waitFor(() => expect(streams).toHaveLength(2));
    expect(picker().getAttribute("aria-pressed")).toBe("false");
  } finally {
    if (original) Object.defineProperty(globalThis, "createImageBitmap", original);
    else Reflect.deleteProperty(globalThis, "createImageBitmap");
  }
});

test.each([
  { name: "a new desktop tab without Chrome on the runner", existing: false },
  { name: "an existing blank runner tab", existing: true },
])(
  "$name opens dev sites on the device until the user selects the runner",
  async ({ existing }) => {
    const tab = createBrowserTabSummaryFixture({
      page: "host",
      url: "about:blank",
      createdBy: "user",
      shared: false,
      loading: false,
      live: existing,
    });
    const list = testRunnersList();
    list.runners[0]!.capabilities.push(REMOTE_BROWSER_CAPABILITY);
    list.runners[0]!.kind = "remote";
    const visits: string[] = [];
    const host = createTestHostConnection({
      client: {
        browserTabsList: async () => ({ tabs: existing ? [tab] : [] }),
        browserStateRead: async () =>
          existing
            ? { kind: "ready", engine: "chrome_for_testing" }
            : {
                kind: "failed",
                reason: "Missing unzip",
                missingLibraries: [],
                canRetryDownload: true,
              },
        browserTabNavigate: async ({ navigation }) => {
          if (navigation.kind === "address") visits.push("runner " + navigation.address);
        },
        browserTabOpen: async ({ address }) => {
          visits.push("runner " + address);
          return tab;
        },
      },
    });
    const connection = createTestClientConnection({ host });
    connection.queryClient.setQueryData(runnerQueryKeys.list, list);
    const shell = createShellBridgeFixture({
      bridge: {
        browser: { surface: "frame", frames: null },
        portForwards: {
          preview: async (_tabId, { url }) => {
            visits.push("device " + url);
            throw new Error("Tunnel closed");
          },
          open: async () => {
            throw new Error("Unexpected system browser");
          },
          setServerAccess: async () => {},
          forgetRunner: async () => {},
        },
        devicePages: {
          subscribe: () => () => {},
          navigate: async () => {},
          close: async () => {},
          view: createElectronBrowserBridgeFixture(),
        },
      },
    });
    function LinkTarget() {
      const model = useBrowserPanelModel(tab.owner, tab.runnerId);
      useEffect(
        () =>
          model
            ? registerInAppLinkTarget({
                source: model.source,
                blockedReason: model.startBlockedReason,
                open: (url) => model.openTab(crypto.randomUUID(), url),
              })
            : undefined,
        [model],
      );
      return null;
    }
    function Panel() {
      const model = useBrowserPanelModel(tab.owner, tab.runnerId);
      if (!model?.isSynced) return null;
      const id = tab.tabId;
      return model.openingTabIds.has(id) ? (
        model.tabView({
          tab: { id, kind: "browser", entry: { id, kind: "browser", tabId: id }, tab: null },
          isShown: true,
          addressFocusRequest: 1,
        })
      ) : (
        <button type="button" onClick={() => void model.openTab(id, null)}>
          New tab
        </button>
      );
    }
    const view = render(
      withShellPlatform(
        <QueryProvider connection={connection}>
          <BrowserRuntimeProvider>
            {existing ? <RemoteTab tab={tab} /> : <Panel />}
            <LinkTarget />
          </BrowserRuntimeProvider>
        </QueryProvider>,
        shell,
      ),
    );
    if (!existing) fireEvent.click(await view.findByText("New tab"));
    const address = await view.findByPlaceholderText("Type a web address");
    function enter() {
      fireEvent.change(address, { target: { value: "localhost:3000/home" } });
      fireEvent.keyDown(address, { key: "Enter" });
    }
    enter();
    await view.findByText("Tunnel closed");
    expect(visits).toEqual(["device http://localhost:3000/home"]);
    fireEvent.click(view.getByRole("button", { name: "Runner" }));
    enter();
    await waitFor(() =>
      expect(visits).toEqual([
        "device http://localhost:3000/home",
        "runner http://localhost:3000/home",
      ]),
    );
  },
);
