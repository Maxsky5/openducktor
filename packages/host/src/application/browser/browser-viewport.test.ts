import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { describe, expect, test } from "bun:test";
import {
  browserTabSummarySchema,
  encodeBrowserViewFrame,
  type BrowserBox,
  type BrowserViewport,
} from "@openducktor/contracts";
import { Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { BrowserEngineError } from "../../ports/browser-engine-port";
import { createBrowserPageSessionTestDouble } from "../../test-support/browser-page-session-test-double";
import { describePageSize } from "./browser-agent-viewports";
import { BROWSER_HOST_BINDING, BROWSER_HOST_WORLD } from "./browser-page-scripts";
import {
  automationPageDouble,
  createBrowserServiceHarness,
  openInput,
  savedTab,
  tabId,
  taskOwner,
  waitUntil,
} from "./test-support/browser-service-harness";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const failure = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.flip(effect));

const DESKTOP: BrowserViewport = { width: 1280, height: null };
const HOST_WORLD_CONTEXT = 9;

/** Sends a message of the host world script, as the page does through its binding. */
const reportFromPage = (
  page: ReturnType<typeof createBrowserPageSessionTestDouble>,
  message: Record<string, string | number | BrowserBox>,
) => {
  page.emit("Runtime.executionContextCreated", {
    context: {
      id: HOST_WORLD_CONTEXT,
      name: BROWSER_HOST_WORLD,
      origin: "http://localhost:3000",
      auxData: { frameId: "T1" },
    },
  });
  page.emit("Runtime.bindingCalled", {
    name: BROWSER_HOST_BINDING,
    payload: JSON.stringify(message),
    executionContextId: HOST_WORLD_CONTEXT,
  });
};

const summaryOf = async (harness: ReturnType<typeof createBrowserServiceHarness>, id: string) =>
  (await run(harness.service.listTabs())).find((tab) => tab.tabId === id);

describe("browser tab viewport", () => {
  test("Fit panel follows one view and resumes only on a new view of its client", async () => {
    const page = createBrowserPageSessionTestDouble();
    const harness = createBrowserServiceHarness({
      engine: { openSession: () => Effect.succeed(page.session) },
    });
    const id = tabId(1);
    await run(harness.service.openTab(openInput(taskOwner, 1)));
    harness.engine.emit({ type: "tab_attached", tabId: id });
    await waitUntil(() =>
      harness.events.some((event) => event.type === "tab_upserted" && event.tab.live),
    );
    reportFromPage(page, { type: "page_size", width: 800, height: 600 });

    function open(clientId: string) {
      let input = Promise.withResolvers<Uint8Array | null>();
      let ready = Promise.withResolvers<void>();
      const done = run(
        harness.service.view(id, clientId, {
          read() {
            ready.resolve();
            return input.promise;
          },
          async write() {},
          end() {},
          reset() {},
        }),
      );
      return {
        async resize(width: number, claim = false, height = 600) {
          await ready.promise;
          ready = Promise.withResolvers<void>();
          input.resolve(encodeBrowserViewFrame({ type: "page_area", width, height, claim }));
          input = Promise.withResolvers<Uint8Array | null>();
          await ready.promise;
          return harness.engine.viewports.get(id)?.width;
        },
        close() {
          input.resolve(null);
          return done;
        },
      };
    }
    const first = open("local");
    const watcher = open("local");
    try {
      const fitSize = { width: 700, height: 174 };
      await first.resize(fitSize.width, true, fitSize.height);
      harness.engine.emit({
        type: "popup_opened",
        openerTabId: id,
        tabId: tabId(2),
        url: "https://docs.example/",
        surface: "panel",
        keepsOpener: false,
        viewport: fitSize,
      });
      await waitUntil(() =>
        harness.events.some(
          (event) => event.type === "tab_upserted" && event.tab.tabId === tabId(2),
        ),
      );
      const popup = browserTabSummarySchema.parse(await summaryOf(harness, tabId(2)));
      expect(popup).toMatchObject({ viewport: null, fitSize });
      expect(await first.resize(1200, true)).toBe(1200);
      expect(await watcher.resize(640)).toBe(1200);
      expect(await watcher.resize(1200, true)).toBe(1200);
      expect(await first.resize(900)).toBe(1200);
      expect(await watcher.resize(740)).toBe(740);
      await watcher.close();
      expect(await first.resize(800)).toBe(740);
      const other = open("phone");
      const reloaded = open("local");
      try {
        expect(await other.resize(390)).toBe(740);
        expect(await reloaded.resize(950)).toBe(950);
        const fit = () =>
          run(harness.service.setViewport({ runnerId: TEST_RUNNER_ID, tabId: id, viewport: null }));
        expect((await fit()).fitSize).toEqual({ width: 950, height: 600 });
        expect(await reloaded.resize(910)).toBe(910);
        await run(
          harness.service.setViewport({ runnerId: TEST_RUNNER_ID, tabId: id, viewport: DESKTOP }),
        );
        expect(await reloaded.resize(800)).toBe(1280);
        expect(await other.resize(390)).toBe(1280);
        expect((await fit()).fitSize).toEqual({ width: 800, height: 600 });
        expect(await other.resize(420)).toBe(800);
        expect(await reloaded.resize(850)).toBe(850);
      } finally {
        await Promise.all([other.close(), reloaded.close()]);
      }
    } finally {
      await Promise.all([first.close(), watcher.close()]);
      await run(harness.service.dispose());
    }
  });

  test("an agent tab starts 1280 wide, and a user tab fits its panel", async () => {
    const page = createBrowserPageSessionTestDouble("http://localhost:3000/");
    const harness = createBrowserServiceHarness({
      engine: { openSession: () => Effect.succeed(page.session) },
    });
    const opened = run(
      harness.service.runAgentTool(taskOwner, "odt_browser_open", {
        url: "http://localhost:3000/",
      }),
    );
    await waitUntil(() => harness.engine.created.length === 1);
    const agentTab = harness.engine.created[0] ?? "";
    harness.engine.emit({ type: "tab_attached", tabId: agentTab });
    await opened;
    await run(harness.service.openTab(openInput(taskOwner, 2)));

    expect(harness.engine.viewports.get(agentTab)).toEqual(DESKTOP);
    expect((await summaryOf(harness, agentTab))?.viewport).toEqual(DESKTOP);
    expect(harness.engine.viewports.get(tabId(2))).toBeNull();
    expect((await summaryOf(harness, tabId(2)))?.viewport).toBeNull();
  });

  test("a saved tab starts again by its creator, and the saved file keeps no page size", async () => {
    const harness = createBrowserServiceHarness({
      savedTabs: [savedTab(), savedTab({ tabId: tabId(2), createdBy: "user" })],
    });

    expect((await summaryOf(harness, tabId(1)))?.viewport).toEqual(DESKTOP);
    expect((await summaryOf(harness, tabId(2)))?.viewport).toBeNull();

    await run(
      harness.service.setViewport({ runnerId: TEST_RUNNER_ID, tabId: tabId(2), viewport: DESKTOP }),
    );
    // A saved tab that did not start gets the size when it starts.
    expect(harness.engine.viewports.has(tabId(2))).toBe(false);
    await waitUntil(() => harness.tabFile.current.tabs.length === 2);
    expect(JSON.stringify(harness.tabFile.current)).not.toContain("viewport");
    await run(harness.service.startTab({ tabId: tabId(2) }));
    expect(harness.engine.viewports.get(tabId(2))).toEqual(DESKTOP);
  });

  test("a popup tab gets the viewport that the engine gave its page", async () => {
    const harness = createBrowserServiceHarness();
    await run(harness.service.openTab(openInput(taskOwner, 1)));
    const popup = (id: string, surface: "panel" | "popup_window") =>
      harness.engine.emit({
        type: "popup_opened",
        openerTabId: tabId(1),
        tabId: id,
        url: "https://docs.example/",
        surface,
        keepsOpener: surface === "popup_window",
        viewport: surface === "panel" ? { width: 390, height: 844 } : null,
      });

    popup(tabId(2), "panel");
    popup(tabId(3), "popup_window");
    await waitUntil(
      () => harness.events.filter((event) => event.type === "tab_upserted").length > 2,
    );

    expect((await summaryOf(harness, tabId(2)))?.viewport).toEqual({ width: 390, height: 844 });
    expect((await summaryOf(harness, tabId(3)))?.viewport).toBeNull();
    const refused = await failure(
      harness.service.setViewport({ runnerId: TEST_RUNNER_ID, tabId: tabId(3), viewport: DESKTOP }),
    );
    expect(refused).toMatchObject({ code: "browser_unsupported" });
    expect(refused.message).toContain("popup window");
  });

  test("a failed engine change keeps the page size that the tab had", async () => {
    const harness = createBrowserServiceHarness({
      engine: {
        setViewport: (id) =>
          Effect.fail(
            new BrowserEngineError({
              code: "operation_failed",
              operation: "test.setViewport",
              message: "The page is gone.",
              tabId: id,
            }),
          ),
      },
    });
    await run(harness.service.openTab(openInput(taskOwner, 1)));

    const failed = await failure(
      harness.service.setViewport({ runnerId: TEST_RUNNER_ID, tabId: tabId(1), viewport: DESKTOP }),
    );

    expect(failed.message).toContain("The page is gone.");
    expect((await summaryOf(harness, tabId(1)))?.viewport).toBeNull();
  });

  test("the agent tool waits for the page to report its new size", async () => {
    const page = createBrowserPageSessionTestDouble("http://localhost:3000/");
    const harness = createBrowserServiceHarness({
      engine: { openSession: () => Effect.succeed(page.session) },
      savedTabs: [savedTab()],
    });
    let done = false;
    const call = run(
      harness.service.runAgentTool(taskOwner, "odt_browser_set_viewport", {
        tabId: tabId(1),
        width: 390,
      }),
    ).finally(() => {
      done = true;
    });
    await waitUntil(() => harness.engine.created.length === 1);
    harness.engine.emit({ type: "tab_attached", tabId: tabId(1) });
    await waitUntil(() => harness.engine.viewports.get(tabId(1))?.width === 390);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(done).toBe(false);

    reportFromPage(page, { type: "page_size", width: 390, height: 612 });
    const result = await call;

    expect(result.content).toEqual([
      {
        type: "text",
        text: `Tab ${tabId(1)} page size: 390 wide, height follows the panel (612 px).`,
      },
    ]);
    const listed = await run(harness.service.runAgentTool(taskOwner, "odt_browser_list", {}));
    expect(JSON.stringify(listed.content)).toContain(
      "Page size: 390 wide, height follows the panel (612 px).",
    );
  });

  test("the agent tool stops waiting for a page that does not report its new size", async () => {
    const page = createBrowserPageSessionTestDouble("http://localhost:3000/");
    const harness = createBrowserServiceHarness({
      engine: { openSession: () => Effect.succeed(page.session) },
    });
    await run(harness.service.openTab(openInput(taskOwner, 1)));
    await run(
      harness.service.setShared({ runnerId: TEST_RUNNER_ID, tabId: tabId(1), shared: true }),
    );
    harness.engine.emit({ type: "tab_attached", tabId: tabId(1) });
    await waitUntil(() => Effect.runSync(harness.service.listTabs()).some((tab) => tab.live));

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const call = yield* Effect.forkChild(
          harness.service.runAgentTool(taskOwner, "odt_browser_set_viewport", {
            tabId: tabId(1),
            width: 390,
          }),
        );
        yield* Effect.promise(() =>
          waitUntil(() => harness.engine.viewports.get(tabId(1))?.width === 390),
        );
        // The page sends no `page_size` report, so only the report wait ends the call.
        yield* TestClock.adjust(Duration.seconds(2));
        return yield* Fiber.join(call);
      }).pipe(Effect.provide(TestClock.layer())),
    );

    expect(result.content).toEqual([
      {
        type: "text",
        text: `Tab ${tabId(1)} page size: 390 wide, height follows the panel. The page did not report its new size yet.`,
      },
    ]);
  });

  test("an agent click pans the panel so the user sees the point and its marker", async () => {
    const reveals: BrowserBox[] = [];
    const page = createBrowserPageSessionTestDouble("http://localhost:3000/");
    const harness = createBrowserServiceHarness({
      engine: {
        openSession: () => Effect.succeed(page.session),
        panels: {
          reveal: (_id, box) => Effect.sync(() => void reveals.push(box)),
        },
      },
      automation: {
        connect: () =>
          Effect.succeed(
            automationPageDouble({
              elementPoint: () => Effect.succeed({ x: 1100, y: 300 }),
              click: () => Effect.void,
            }),
          ),
      },
      savedTabs: [savedTab()],
    });

    const call = run(
      harness.service.runAgentTool(taskOwner, "odt_browser_click", { tabId: tabId(1), ref: "e1" }),
    );
    await waitUntil(() => harness.engine.created.length === 1);
    harness.engine.emit({ type: "tab_attached", tabId: tabId(1) });
    await call;

    await waitUntil(() => reveals.length === 1);
    expect(reveals).toEqual([{ x: 1079, y: 279, width: 42, height: 42 }]);
  });
});

describe("annotation reveal", () => {
  test("pans the panel to the box of the element that the page revealed", async () => {
    const reveals: BrowserBox[] = [];
    const box = { x: 1000, y: 200, width: 80, height: 30 };
    const page = createBrowserPageSessionTestDouble("http://localhost:3000/");
    const harness = createBrowserServiceHarness({
      engine: {
        openSession: () => Effect.succeed(page.session),
        panels: {
          reveal: (_id, revealed) => Effect.sync(() => void reveals.push(revealed)),
        },
      },
    });
    await run(harness.service.openTab(openInput(taskOwner, 1)));
    harness.engine.emit({ type: "tab_attached", tabId: tabId(1) });
    await waitUntil(() => Effect.runSync(harness.service.listTabs()).some((tab) => tab.live));

    reportFromPage(page, { type: "reveal_box", box });

    await waitUntil(() => reveals.length === 1);
    expect(reveals).toEqual([box]);
  });
});

describe("describePageSize", () => {
  const panel = { surface: "panel" as const };
  const cases: Array<[string, Parameters<typeof describePageSize>, string]> = [
    [
      "a width in a panel",
      [{ ...panel, viewport: DESKTOP }, true, { width: 1280, height: 612 }],
      "1280 wide, height follows the panel (612 px)",
    ],
    [
      "a width and a height",
      [{ ...panel, viewport: { width: 1280, height: 900 } }, true, null],
      "1280 × 900 px",
    ],
    [
      "no viewport in a panel",
      [{ ...panel, viewport: null }, true, { width: 500, height: 612 }],
      "fits the panel (500 × 612 px)",
    ],
    ["no live page", [{ ...panel, viewport: null }, true, null], "fits the panel"],
    [
      "a width in the web runner",
      [{ ...panel, viewport: DESKTOP }, false, { width: 1280, height: 800 }],
      "1280 wide, default height (800 px)",
    ],
    [
      "no viewport in the web runner",
      [{ ...panel, viewport: null }, false, { width: 1280, height: 800 }],
      "default size (1280 × 800 px)",
    ],
    [
      "a popup window",
      [{ surface: "popup_window", viewport: null }, true, { width: 600, height: 400 }],
      "follows its popup window",
    ],
  ];
  test.each(cases)("%s", (_name, input, text) => {
    expect(describePageSize(...input)).toBe(text);
  });
});
