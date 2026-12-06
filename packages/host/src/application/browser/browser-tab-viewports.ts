import {
  BROWSER_DESKTOP_VIEWPORT_WIDTH,
  type BrowserTabCreator,
  type BrowserTabSummary,
  type BrowserViewport,
  sameBrowserViewport,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { SerialGate } from "../../effect/serial-gate";
import type { BrowserEnginePort } from "../../ports/browser-engine-port";
import { BrowserServiceError } from "./browser-service-error";
import type { BrowserTabRegistry } from "./browser-tab-registry";

/** The page size that a tab starts with. An agent tab starts with a desktop width. */
export const browserStartingViewport = (createdBy: BrowserTabCreator): BrowserViewport | null =>
  createdBy === "agent" ? { width: BROWSER_DESKTOP_VIEWPORT_WIDTH, height: null } : null;

/** The page size of each tab: the one value that the agent tool and the toolbar write. */
export const createBrowserTabViewports = ({
  gate,
  registry,
  engine,
}: {
  /** The gate of the tab service, so a size change never runs beside a start or a close. */
  gate: SerialGate;
  registry: BrowserTabRegistry;
  engine: Pick<BrowserEnginePort, "setViewport">;
}) => {
  /**
   * Sets or clears the page size of a tab. A started tab changes its page first, so a failure
   * leaves the size as it was. A saved tab that did not start gets the size when it starts.
   * `changed` is true when the page got a new size.
   */
  const setViewport = (
    tabId: string,
    viewport: BrowserViewport | null,
  ): Effect.Effect<{ summary: BrowserTabSummary; changed: boolean }, BrowserServiceError> =>
    gate.run(
      tabId,
      Effect.gen(function* () {
        const operation = "browser.tab.set_viewport";
        const record = yield* registry.require(tabId, operation);
        if (record.summary.page === "frame") {
          return yield* new BrowserServiceError({
            code: "browser_invalid_input",
            operation,
            message: "This tab shows its page in a frame of the app, which fits its panel.",
            tabId,
          });
        }
        if (record.summary.surface === "popup_window") {
          return yield* new BrowserServiceError({
            code: "browser_unsupported",
            operation,
            message: "This tab is a popup window. Its page follows the size of its popup window.",
            tabId,
          });
        }
        if (sameBrowserViewport(record.summary.viewport, viewport)) {
          return { summary: record.summary, changed: false };
        }
        const changed = record.summary.started
          ? yield* engine.setViewport(tabId, viewport).pipe(
              Effect.mapError(
                (cause) =>
                  new BrowserServiceError({
                    code: "browser_engine_error",
                    operation,
                    message: `The browser could not change the page size: ${cause.message}`,
                    tabId,
                    cause,
                  }),
              ),
            )
          : false;
        registry.update(tabId, (summary) => ({ ...summary, viewport }));
        return { summary: registry.get(tabId)?.summary ?? record.summary, changed };
      }),
    );

  return { setViewport };
};
