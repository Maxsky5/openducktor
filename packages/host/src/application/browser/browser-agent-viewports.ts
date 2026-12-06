import {
  type BrowserPageSize,
  type BrowserTabSummary,
  type BrowserViewport,
  ODT_BROWSER_VIEWPORT_FORM_MESSAGE,
  type OdtBrowserToolInput,
} from "@openducktor/contracts";
import { Duration, Effect } from "effect";
import type { BrowserEnginePort } from "../../ports/browser-engine-port";
import { textResult } from "./browser-agent-tool-text";
import { BrowserServiceError } from "./browser-service-error";
import type { BrowserTabRegistry } from "./browser-tab-registry";
import type { BrowserTabService } from "./browser-tab-service";

/**
 * The page size of a tab, such as `1280 wide, height follows the panel (612 px)`. `pageSize` is the
 * last size that the page reported, or null for a tab without a live page. `showsPagesToUser` is
 * true in Electron, where a panel shows the page.
 */
export const describePageSize = (
  summary: Pick<BrowserTabSummary, "surface" | "viewport">,
  showsPagesToUser: boolean,
  pageSize: BrowserPageSize | null,
): string => {
  if (summary.surface === "popup_window") return "follows its popup window";
  const { viewport } = summary;
  if (viewport !== null && viewport.height !== null)
    return `${viewport.width} × ${viewport.height} px`;
  const size =
    pageSize === null
      ? null
      : { width: Math.round(pageSize.width), height: Math.round(pageSize.height) };
  // The current size in parentheses, when the page reported one.
  const measured = (text: (current: BrowserPageSize) => string): string =>
    size === null ? "" : ` (${text(size)})`;
  if (viewport === null) {
    const fullSize = measured((current) => `${current.width} × ${current.height} px`);
    return `${showsPagesToUser ? "fits the panel" : "default size"}${fullSize}`;
  }
  // No panel shows a web runner page, so a free height is the default height there.
  const height = showsPagesToUser ? "height follows the panel" : "default height";
  return `${viewport.width} wide, ${height}${measured((current) => `${current.height} px`)}`;
};

/** How long `odt_browser_set_viewport` waits for the page to report its new size. */
const PAGE_SIZE_REPORT_WAIT = Duration.seconds(2);

/** The page size part of the agent tools: the size report and `odt_browser_set_viewport`. */
export const createBrowserAgentViewports = ({
  engine,
  registry,
  tabs,
}: {
  engine: Pick<BrowserEnginePort, "showsPagesToUser">;
  registry: Pick<BrowserTabRegistry, "get">;
  tabs: Pick<BrowserTabService, "live" | "setViewport">;
}) => {
  /** The page size report of a tab, such as `1280 wide, height follows the panel (612 px)`. */
  const pageSizeOf = (summary: BrowserTabSummary): string =>
    describePageSize(
      summary,
      engine.showsPagesToUser,
      tabs.live(summary.tabId)?.pageSize() ?? null,
    );

  /**
   * Sets the page size inside the turn of the tab. When the page size changes, it waits for the
   * page to report its new size, so the next call sees the new layout. A live page reports within
   * one frame, so a page that does not report in `PAGE_SIZE_REPORT_WAIT` is stuck or gone: the size
   * applies anyway, and the result says so.
   */
  const resizePage = (tabId: string, viewport: BrowserViewport | null) =>
    Effect.gen(function* () {
      const change = tabs.setViewport(tabId, viewport);
      const host = tabs.live(tabId);
      const { value, reported } =
        host === null
          ? { value: yield* change, reported: true }
          : yield* host.awaitPageSizeAfter(change, ({ changed }) => changed, PAGE_SIZE_REPORT_WAIT);
      const pending = reported ? "" : " The page did not report its new size yet.";
      return textResult(`Tab ${tabId} page size: ${pageSizeOf(value.summary)}.${pending}`);
    });

  return {
    sizeText: pageSizeOf,
    /** The page size report of a tab by its ID. */
    sizeTextOf: (tabId: string): string => {
      const summary = registry.get(tabId)?.summary;
      return summary === undefined ? "unknown, the tab closed" : pageSizeOf(summary);
    },
    resize: resizePage,
  };
};

/** The viewport of an `odt_browser_set_viewport` call. Null fits the panel again. */
export const requestedBrowserViewport = (
  params: OdtBrowserToolInput<"odt_browser_set_viewport">,
  operation: string,
): Effect.Effect<BrowserViewport | null, BrowserServiceError> => {
  if (params.fitPanel === true) return Effect.succeed(null);
  if (params.width === undefined) {
    return Effect.fail(
      new BrowserServiceError({
        code: "browser_invalid_input",
        operation,
        message: ODT_BROWSER_VIEWPORT_FORM_MESSAGE,
        tabId: params.tabId,
      }),
    );
  }
  return Effect.succeed({ width: params.width, height: params.height ?? null });
};
