import type {
  BROWSER_OPERATIONS,
  HTML_PREVIEW_OPERATIONS,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { BrowserService } from "../../../application/browser/browser-service-types";
import type { OperationHandlers } from "../runner-link-operations";
import type { SessionHtmlPreviewStorePort } from "../../../ports/session-html-preview-store-port";

/** Runs the browser and HTML preview operations of the server on the runner. */
export const createBrowserOperationHandlers = (
  browserService: Pick<BrowserService, "closeOwnerTabs" | "removeWorkspace">,
  previewStore: Pick<SessionHtmlPreviewStorePort, "removeWorkspace">,
): OperationHandlers<typeof BROWSER_OPERATIONS & typeof HTML_PREVIEW_OPERATIONS> => ({
  "browser.closeOwnerTabs": ({ owner }) =>
    Effect.suspend(() => {
      let closedCount = 0;
      return browserService
        .closeOwnerTabs(owner, () => {
          closedCount += 1;
        })
        .pipe(Effect.map((closed) => ({ closed, closedCount })));
    }),
  "browser.removeWorkspace": ({ workspaceId }) => browserService.removeWorkspace(workspaceId),
  "htmlPreviews.removeWorkspace": ({ workspaceId }) => previewStore.removeWorkspace(workspaceId),
});
