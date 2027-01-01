import {
  BROWSER_DESKTOP_VIEWPORT_WIDTH,
  type BrowserTabCreator,
  type BrowserPageSize,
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
  const owners = new Map<
    string,
    { clientId: string; viewId: string | null; size: BrowserPageSize }
  >();
  registry.onTabChange((prev, next) => {
    if (prev && !next) owners.delete(prev.tabId);
  });

  /** The engine applies a size before the service publishes it or changes the owner. */
  const setViewport = (
    tabId: string,
    viewport: BrowserViewport | null,
    fit?: { clientId: string; viewId: string; size: BrowserPageSize; claim: boolean },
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
        const owner = owners.get(tabId);
        if (fit && !fit.claim) {
          if (owner?.viewId !== fit.viewId) return { summary: record.summary, changed: false };
          // Keep the latest area for when the agent clears the fixed viewport.
          if (record.summary.viewport) {
            owner.size = fit.size;
            return { summary: record.summary, changed: false };
          }
        }
        const fitSize = viewport
          ? null
          : (fit?.size ?? owner?.size ?? record.summary.fitSize ?? null);
        const size = fitSize ?? viewport;
        const same =
          sameBrowserViewport(record.summary.viewport, viewport) &&
          sameBrowserViewport(record.summary.fitSize ?? null, fitSize);
        const changed =
          !same && record.summary.started
            ? yield* engine.setViewport(tabId, size).pipe(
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
        if (fit) owners.set(tabId, { clientId: fit.clientId, viewId: fit.viewId, size: fit.size });
        if (!same) registry.update(tabId, (summary) => ({ ...summary, viewport, fitSize }));
        return { summary: registry.get(tabId)?.summary ?? record.summary, changed };
      }),
    );

  // Only a newly attached view can resume Fit panel. An existing observer stays passive.
  const attachViewport = (tabId: string, clientId: string, viewId: string) =>
    Effect.acquireRelease(
      gate.run(
        tabId,
        Effect.sync(() => {
          const owner = owners.get(tabId);
          if (owner?.viewId === null && owner.clientId === clientId) owner.viewId = viewId;
          return (size: BrowserPageSize, claim: boolean) =>
            setViewport(tabId, null, { clientId, viewId, size, claim });
        }),
      ),
      () =>
        gate.run(
          tabId,
          Effect.sync(() => {
            const owner = owners.get(tabId);
            if (owner?.viewId === viewId) owner.viewId = null;
          }),
        ),
    );

  return { setViewport, attachViewport };
};
