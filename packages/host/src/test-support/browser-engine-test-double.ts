import type { BrowserEngineState, BrowserViewport } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  BrowserEngineError,
  type BrowserEngineEvent,
  type BrowserEnginePort,
} from "../ports/browser-engine-port";

/**
 * A browser engine with no pages. It records created and closed tabs and lets a test emit engine
 * events. `openSession` fails, so a test that needs a page uses a real engine or its own double.
 */
export const createBrowserEngineTestDouble = (
  overrides: Partial<BrowserEnginePort> & { initialState?: BrowserEngineState } = {},
) => {
  const listeners = new Set<(event: BrowserEngineEvent) => void>();
  const created: string[] = [];
  const closed: string[] = [];
  const reloaded: string[] = [];
  /** The viewport of each created tab, from its spec and each later `setViewport`. */
  const viewports = new Map<string, BrowserViewport | null>();
  let state: BrowserEngineState = overrides.initialState ?? {
    kind: "ready",
    engine: "electron_webview",
  };
  const engine: BrowserEnginePort = {
    kind: "electron_webview",
    installer: null,
    windows: null,
    devTools: null,
    panels: null,
    // Most tests open host pages. A web runner test sets the default to frame, so user tabs become frames.
    defaultUserPage: "host",
    state: () => state,
    createTab: (spec) =>
      Effect.sync(() => {
        created.push(spec.tabId);
        viewports.set(spec.tabId, spec.viewport);
      }),
    setViewport: (tabId, viewport) =>
      Effect.sync(() => {
        viewports.set(tabId, viewport);
        return true;
      }),
    closeTab: (tabId) => Effect.sync(() => void closed.push(tabId)),
    openSession: (tabId) =>
      Effect.fail(
        new BrowserEngineError({
          code: "tab_not_found",
          operation: "test.openSession",
          message: "The test engine has no pages.",
          tabId,
        }),
      ),
    holdWake: () => Effect.void,
    reloadPage: (tabId) => Effect.sync(() => void reloaded.push(tabId)),
    captureScreenshot: (tabId) =>
      Effect.fail(
        new BrowserEngineError({
          code: "tab_not_found",
          operation: "test.captureScreenshot",
          message: "The test engine has no pages.",
          tabId,
        }),
      ),
    allowNextUnload: () => Effect.void,
    revokeSitePermissions: () => Effect.void,
    deleteWorkspaceProfile: () => Effect.void,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: () => Effect.void,
    ...overrides,
  };
  return {
    engine,
    created,
    closed,
    reloaded,
    viewports,
    emit: (event: BrowserEngineEvent) => {
      for (const listener of Array.from(listeners)) {
        listener(event);
      }
    },
    setState: (next: BrowserEngineState) => {
      state = next;
    },
  };
};
