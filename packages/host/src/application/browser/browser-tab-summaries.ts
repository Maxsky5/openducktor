import {
  BROWSER_BLANK_URL,
  type BrowserTabCreator,
  type BrowserTabOwner,
  type BrowserTabPage,
  type BrowserTabSummary,
  type BrowserTabSurface,
  type BrowserViewport,
} from "@openducktor/contracts";
import type { BrowserEngineEvent } from "../../ports/browser-engine-port";
import type { BrowserSavedTab } from "../../ports/browser-tab-store-port";
import type { BrowserTabRegistry } from "./browser-tab-registry";
import { browserStartingViewport } from "./browser-tab-viewports";

export function browserTabSummaries(
  runnerId: string,
  defaultPage: BrowserTabPage,
  registry: BrowserTabRegistry,
) {
  /** The web runner shows user tabs in frames of its app. Other pages run on the host. */
  const pageOf = (createdBy: BrowserTabCreator): BrowserTabPage =>
    createdBy === "agent" ? "host" : defaultPage;

  const newSummary = (input: {
    tabId: string;
    owner: BrowserTabOwner;
    createdBy: BrowserTabCreator;
    shared: boolean;
    openerTabId: string | null;
    surface: BrowserTabSurface;
    url: string;
    page?: BrowserTabPage;
    viewport: BrowserViewport | null;
    fitSize?: BrowserTabSummary["fitSize"];
  }): BrowserTabSummary => {
    const page = input.page ?? pageOf(input.createdBy);
    return {
      ...input,
      runnerId,
      revision: 1,
      // Agents cannot reach a frame page, so only a user tab with a host page can be shared.
      shared: input.createdBy === "user" && page === "host" && input.shared,
      page,
      started: page === "host",
      live: false,
      title: null,
      favicon: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      error: null,
      prompts: [],
      downloads: [],
      agentActive: false,
    };
  };

  const popupSummary = (
    opener: BrowserTabSummary,
    event: Extract<BrowserEngineEvent, { type: "popup_opened" }>,
  ) => {
    // A fitted panel can be smaller than a fixed viewport.
    const fitSize =
      opener.fitSize && event.viewport?.height != null
        ? { width: event.viewport.width, height: event.viewport.height }
        : null;
    return newSummary({
      tabId: event.tabId,
      owner: opener.owner,
      createdBy: opener.createdBy,
      page: opener.page,
      shared: opener.shared,
      openerTabId: event.keepsOpener ? opener.tabId : null,
      surface: event.surface,
      url: event.url,
      viewport: fitSize ? null : event.viewport,
      fitSize,
    });
  };

  /** Adds the saved tabs of the last run. They get a page with `startTab`. */
  const addSaved = (saved: readonly BrowserSavedTab[]): void => {
    for (const tab of saved) {
      registry.add({
        ...newSummary({
          tabId: tab.tabId,
          owner: tab.owner,
          createdBy: tab.createdBy,
          shared: tab.shared,
          openerTabId: null,
          surface: "panel",
          url: tab.url === "" ? BROWSER_BLANK_URL : tab.url,
          // The page size is live state, so a tab of an earlier run starts again by its creator.
          viewport: browserStartingViewport(tab.createdBy),
        }),
        title: tab.title,
        started: false,
      });
    }
  };

  return { pageOf, newSummary, popupSummary, addSaved };
}
