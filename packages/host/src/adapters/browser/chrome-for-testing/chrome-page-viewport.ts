import {
  BROWSER_DEFAULT_PAGE_SIZE,
  type BrowserViewport,
  browserPageSize,
} from "@openducktor/contracts";
import { type CdpConnection, cdpCommand } from "../cdp/cdp-target-session";

/**
 * Sets the page size on the session of the engine. Every page gets an override, also a page without
 * a viewport: the window size includes the window frame, so a page without an override is shorter
 * than the default page size. The override stays across navigations while that session lives,
 * which is as long as the page. Host sessions attach separately, so their end keeps it.
 */
export const applyChromeViewport = (
  connection: CdpConnection,
  sessionId: string,
  viewport: BrowserViewport | null,
) =>
  cdpCommand(connection, sessionId, "Emulation.setDeviceMetricsOverride", {
    ...browserPageSize(viewport, BROWSER_DEFAULT_PAGE_SIZE),
    deviceScaleFactor: 0,
    mobile: false,
  });
