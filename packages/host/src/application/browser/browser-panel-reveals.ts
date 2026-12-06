import type { BrowserBox } from "@openducktor/contracts";
import { Effect } from "effect";
import type { BrowserEngineError, BrowserEnginePanels } from "../../ports/browser-engine-port";
import { BROWSER_AGENT_MARKER_SIZE } from "./browser-page-scripts";

/**
 * Pans the panel of a tab so the user sees a part of its page. An engine without panels shows no
 * page, and a popup window tab has no panel, so they have nothing to pan. A tab can close while a
 * page report is on the way, so a gone tab pans nothing.
 */
export const createBrowserPanelReveals = (panels: BrowserEnginePanels | null) => {
  const revealBox = (tabId: string, box: BrowserBox): Effect.Effect<void, BrowserEngineError> =>
    panels === null
      ? Effect.void
      : panels.reveal(tabId, box).pipe(
          Effect.catchIf(
            (cause) => cause.code === "tab_not_found" || cause.code === "unsupported",
            () => Effect.void,
          ),
        );
  return {
    /** Pans to the box of an element that the page scrolled to. */
    revealBox,
    /** Pans so the user sees the point of an agent action and the marker around it. */
    revealAgentPoint: (tabId: string, point: { x: number; y: number }) => {
      const half = BROWSER_AGENT_MARKER_SIZE / 2;
      return revealBox(tabId, {
        x: point.x - half,
        y: point.y - half,
        width: BROWSER_AGENT_MARKER_SIZE,
        height: BROWSER_AGENT_MARKER_SIZE,
      });
    },
  };
};
