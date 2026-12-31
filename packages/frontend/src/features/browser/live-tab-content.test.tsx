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
import { createBrowserTabSummaryFixture } from "@/test-utils/session-panel-fixtures";
import { BrowserRuntimeProvider } from "./browser-runtime";
import { BrowserTabContent } from "./browser-tab-content";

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
          <BrowserTabContent tab={tab} isShown addressFocusRequest={0} />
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

test("a remote user tab opens dev sites on the device until the user selects the runner", async () => {
  const tab = createBrowserTabSummaryFixture({
    page: "host",
    url: "about:blank",
    createdBy: "user",
    shared: false,
    loading: false,
    live: true,
  });
  const list = testRunnersList();
  list.runners[0]!.capabilities.push(REMOTE_BROWSER_CAPABILITY);
  list.runners[0]!.kind = "remote";
  const visits: string[] = [];
  const host = createTestHostConnection({
    client: {
      browserTabsList: async () => ({ tabs: [tab] }),
      browserStateRead: async () => ({ kind: "ready", engine: "chrome_for_testing" }),
      browserTabNavigate: async ({ navigation }) => {
        if (navigation.kind === "address") visits.push("runner " + navigation.address);
      },
    },
  });
  const connection = createTestClientConnection({ host });
  connection.queryClient.setQueryData(runnerQueryKeys.list, list);
  const shell = createShellBridgeFixture({
    bridge: {
      browser: { surface: "frame", frames: null },
      portForwards: {
        preview: async ({ url }) => {
          visits.push("device " + url);
          throw new Error("Tunnel closed");
        },
        open: async () => {
          throw new Error("Unexpected system browser");
        },
        setServerAccess: async () => {},
        forgetRunner: async () => {},
      },
    },
  });
  const view = render(
    withShellPlatform(
      <QueryProvider connection={connection}>
        <BrowserRuntimeProvider>
          <BrowserTabContent tab={tab} isShown addressFocusRequest={0} />
        </BrowserRuntimeProvider>
      </QueryProvider>,
      shell,
    ),
  );
  const address = view.getByPlaceholderText("Type a web address");
  function enter() {
    fireEvent.change(address, { target: { value: "localhost:3000/home" } });
    fireEvent.keyDown(address, { key: "Enter" });
  }
  enter();
  await view.findByText("Tunnel closed");
  expect(visits).toEqual(["device http://localhost:3000/home"]);
  fireEvent.click(view.getByRole("button", { name: "Runner" }));
  enter();
  expect(visits).toEqual([
    "device http://localhost:3000/home",
    "runner http://localhost:3000/home",
  ]);
});
