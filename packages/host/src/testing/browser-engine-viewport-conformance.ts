import { z } from "zod";
import {
  BROWSER_HOST_BINDING,
  BROWSER_HOST_WORLD,
  BROWSER_HOST_WORLD_SCRIPT,
} from "../application/browser/browser-page-scripts";
import {
  BROWSER_WHEEL_PAN_BINDING,
  BROWSER_WHEEL_PAN_SCRIPT,
  BROWSER_WHEEL_PAN_WORLD,
} from "../application/browser/browser-wheel-pan-script";
import { bindingCalledSchema, executionContextCreatedSchema } from "../ports/browser-cdp-schemas";
import type { CdpSession } from "../ports/browser-engine-port";
import {
  type BrowserConformanceInput,
  evaluate,
  evaluateValue,
  run,
  WAIT_TIMEOUT_MS,
  waitForPage,
  waitForValue,
  withSession,
  withTab,
} from "./browser-engine-conformance-support";

/** `setViewport` sets the page size, and the size stays after a navigation to another site. */
export const verifyViewport = (input: BrowserConformanceInput): Promise<void> =>
  withTab(input, "/page", (tabId) =>
    withSession(input, tabId, async (session) => {
      await waitForPage(session, "Conformance page");
      const changed = await run(input.engine.setViewport(tabId, { width: 390, height: 600 }));
      if (!changed) throw new Error("setViewport did not report a new page size.");
      await waitForValue(session, "`${innerWidth}x${innerHeight}`", "390x600");
      // `localhost` and `127.0.0.1` are two sites, so the page gets a new renderer.
      const otherSite = input.pages.origin.replace("127.0.0.1", "localhost");
      await session.request("Page.navigate", { url: `${otherSite}/second` });
      await waitForValue(session, "location.origin", otherSite);
      await waitForPage(session, "Second page");
      await waitForValue(session, "`${innerWidth}x${innerHeight}`", "390x600");
      // Fit panel gives the default size again: 1280 × 800.
      await run(input.engine.setViewport(tabId, { width: 1280, height: null }));
      await waitForValue(session, "`${innerWidth}x${innerHeight}`", "1280x800");
      const reset = await run(input.engine.setViewport(tabId, null));
      if (reset) throw new Error("Clearing a 1280 wide viewport reported a new page size.");
      // The page keeps its size: no late resize follows the clear.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await waitForValue(session, "`${innerWidth}x${innerHeight}`", "1280x800");
    }),
  );

/**
 * The wheel pan script reports a horizontal wheel delta only when the page did not cancel it and
 * no element under the pointer could still scroll that way.
 */
export const verifyWheelPanRule = (input: BrowserConformanceInput): Promise<void> =>
  withTab(input, "/wide", (tabId) =>
    withSession(input, tabId, async (session) => {
      await waitForPage(session, "Wide page");
      const pans = await installWheelPanScript(session);
      // The middle of each 100 px high block of the page, under its 8 px body margin.
      const centerOf = { table: 58, trap: 158, plain: 258, rtl: 358 };
      const wheel = (block: keyof typeof centerOf, deltaX: number) =>
        session.request("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: 100,
          y: centerOf[block],
          deltaX,
          deltaY: 0,
        });

      // The table scrolls, so the panel stays.
      await wheel("table", 100);
      await waitForValue(session, "document.getElementById('table').scrollLeft > 0", true);
      // A table at its end leaves the delta to the panel.
      await evaluate(
        session,
        "(() => { const table = document.getElementById('table'); table.scrollLeft = table.scrollWidth; })()",
      );
      await wheel("table", 100);
      // The page cancels the wheel over the trap.
      await wheel("trap", 100);
      // An RTL table starts at its right edge, so a wheel to the left scrolls it.
      await wheel("rtl", -100);
      await waitForValue(session, "document.getElementById('rtl').scrollLeft < 0", true);
      await wheel("plain", -50);
      await waitForCondition("the wheel pan of the plain area", () => pans.includes(-50));
      if (JSON.stringify(pans) !== "[100,-50]") {
        throw new Error(`The page reported the wheel pans ${JSON.stringify(pans)}, not [100,-50].`);
      }
    }),
  );

/**
 * A revealed annotation reports the box of its element after the scroll, also on a page that
 * scrolls smoothly, so the host pans the panel to where the element is.
 */
export const verifyRevealAfterSmoothScroll = (input: BrowserConformanceInput): Promise<void> =>
  withTab(input, "/smooth", (tabId) =>
    withSession(input, tabId, async (session) => {
      await waitForPage(session, "Smooth page");
      const boxes: { y: number; height: number }[] = [];
      const { contextId } = await installHostWorld(session, (message) => {
        if (message.type === "reveal_box" && message.box !== undefined) boxes.push(message.box);
      });
      await session.request("Runtime.evaluate", {
        contextId,
        expression: `globalThis.__odtSetAnchors([{ annotationId: "a", selectors: ["#target"] }]);
globalThis.__odtRevealAnchor("a");`,
      });
      await waitForCondition("the reveal box", () => boxes.length > 0);
      const box = boxes[0];
      const innerHeight = z.number().parse(await evaluateValue(session, "innerHeight"));
      if (box === undefined || box.y < 0 || box.y + box.height > innerHeight) {
        throw new Error(
          `The reveal box ${JSON.stringify(box)} is outside the ${innerHeight} px high viewport.`,
        );
      }
    }),
  );

/** A report of the host world script. The checks read only its type and box. */
const hostWorldReportSchema = z.object({
  type: z.string(),
  box: z.object({ y: z.number(), height: z.number() }).optional(),
});
type HostWorldReport = z.infer<typeof hostWorldReportSchema>;

/**
 * Runs the host world script in the page as the host does, and waits for its first page size
 * report. Returns the ID of the host world context.
 */
const installHostWorld = async (
  session: CdpSession,
  onReport: (message: HostWorldReport) => void,
): Promise<{ contextId: number }> => {
  let sized = false;
  let contextId: number | null = null;
  session.subscribe((event) => {
    if (event.method === "Runtime.executionContextCreated") {
      const { context } = executionContextCreatedSchema.parse(event.params);
      if (context.name === BROWSER_HOST_WORLD) contextId = context.id;
      return;
    }
    if (event.method !== "Runtime.bindingCalled") return;
    const called = bindingCalledSchema.parse(event.params);
    if (called.name !== BROWSER_HOST_BINDING) return;
    const message = hostWorldReportSchema.parse(JSON.parse(called.payload));
    if (message.type === "page_size") sized = true;
    onReport(message);
  });
  await session.request("Runtime.enable");
  await session.request("Runtime.addBinding", {
    name: BROWSER_HOST_BINDING,
    executionContextName: BROWSER_HOST_WORLD,
  });
  await session.request("Page.addScriptToEvaluateOnNewDocument", {
    source: BROWSER_HOST_WORLD_SCRIPT,
    worldName: BROWSER_HOST_WORLD,
    runImmediately: true,
  });
  await waitForCondition("the page size report", () => sized && contextId !== null);
  if (contextId === null) throw new Error("The host world has no execution context.");
  return { contextId };
};

/**
 * Runs the wheel pan script in its isolated world, as an engine with panels does, and collects
 * each delta that it reports.
 */
const installWheelPanScript = async (session: CdpSession): Promise<number[]> => {
  const pans: number[] = [];
  let installed = false;
  session.subscribe((event) => {
    if (event.method === "Runtime.executionContextCreated") {
      const { context } = executionContextCreatedSchema.parse(event.params);
      if (context.name === BROWSER_WHEEL_PAN_WORLD) installed = true;
      return;
    }
    if (event.method !== "Runtime.bindingCalled") return;
    const called = bindingCalledSchema.parse(event.params);
    if (called.name === BROWSER_WHEEL_PAN_BINDING) pans.push(Number(called.payload));
  });
  await session.request("Runtime.enable");
  await session.request("Runtime.addBinding", {
    name: BROWSER_WHEEL_PAN_BINDING,
    executionContextName: BROWSER_WHEEL_PAN_WORLD,
  });
  await session.request("Page.addScriptToEvaluateOnNewDocument", {
    source: BROWSER_WHEEL_PAN_SCRIPT,
    worldName: BROWSER_WHEEL_PAN_WORLD,
    runImmediately: true,
  });
  await waitForCondition("the wheel pan world", () => installed);
  return pans;
};

/** Waits until `ready` returns true. */
const waitForCondition = async (description: string, ready: () => boolean): Promise<void> => {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}.`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
