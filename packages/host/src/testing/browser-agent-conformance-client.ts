import { Effect } from "effect";
import { createPlaywrightBrowserAutomation } from "../adapters/browser/playwright/playwright-browser-automation";
import { type CdpProxyClient, openCdpProxyClient } from "../application/browser/browser-cdp-proxy";
import type {
  BrowserAutomationMessage,
  BrowserAutomationPage,
} from "../ports/browser-automation-port";
import {
  type BrowserConformanceInput,
  run,
  WAIT_TIMEOUT_MS,
} from "./browser-engine-conformance-support";

/** An `agent` client of the CDP proxy that Playwright drives, as the agent browser tools do. */
export const connectAgent = async (
  input: BrowserConformanceInput,
  tabId: string,
): Promise<{ page: BrowserAutomationPage; proxy: CdpProxyClient }> => {
  let receiver: ((message: BrowserAutomationMessage) => void) | null = null;
  let closeReceiver: ((reason: string) => void) | null = null;
  const proxy = await run(
    openCdpProxyClient({
      kind: "agent",
      tabId,
      engine: input.engine,
      send: (message) => receiver?.(message),
      onEnded: () => closeReceiver?.("The page closed."),
    }),
  );
  const page = await run(
    createPlaywrightBrowserAutomation()
      .connect(
        {
          send: (command) => proxy.receive(command),
          receive: (listener) => {
            receiver = listener;
          },
          onClose: (listener) => {
            closeReceiver = listener;
          },
          close: () => {
            Effect.runFork(proxy.close());
          },
        },
        WAIT_TIMEOUT_MS,
      )
      .pipe(Effect.tapError(() => proxy.close())),
  );
  return { page, proxy };
};
