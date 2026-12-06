import { describe, expect, test } from "bun:test";
import type { BrowserBox } from "@openducktor/contracts";
import { Effect, Exit } from "effect";
import { BrowserEngineError } from "../../ports/browser-engine-port";
import { createBrowserPanelReveals } from "./browser-panel-reveals";
import { BROWSER_AGENT_MARKER_SIZE } from "./browser-page-scripts";

const failingPanels = (code: BrowserEngineError["code"]) => ({
  reveal: () =>
    Effect.fail(new BrowserEngineError({ code, operation: "test.reveal", message: code })),
});

describe("the panel reveals", () => {
  test("pan so the whole agent marker shows around the point of an action", async () => {
    const boxes: BrowserBox[] = [];
    const reveals = createBrowserPanelReveals({
      reveal: (_tabId, box) => Effect.sync(() => void boxes.push(box)),
    });

    await Effect.runPromise(reveals.revealAgentPoint("tab", { x: 1100, y: 300 }));

    const half = BROWSER_AGENT_MARKER_SIZE / 2;
    expect(boxes).toEqual([
      {
        x: 1100 - half,
        y: 300 - half,
        width: BROWSER_AGENT_MARKER_SIZE,
        height: BROWSER_AGENT_MARKER_SIZE,
      },
    ]);
  });

  test("pan nothing without panels, for a gone tab, or for a popup window tab", async () => {
    const box = { x: 0, y: 0, width: 10, height: 10 };
    for (const reveals of [
      createBrowserPanelReveals(null),
      createBrowserPanelReveals(failingPanels("tab_not_found")),
      createBrowserPanelReveals(failingPanels("unsupported")),
    ]) {
      expect(Exit.isSuccess(await Effect.runPromiseExit(reveals.revealBox("tab", box)))).toBe(true);
    }
  });

  test("report any other engine failure", async () => {
    const reveals = createBrowserPanelReveals(failingPanels("operation_failed"));
    const exit = await Effect.runPromiseExit(
      reveals.revealBox("tab", { x: 0, y: 0, width: 10, height: 10 }),
    );
    expect(Exit.isFailure(exit)).toBe(true);
  });
});
