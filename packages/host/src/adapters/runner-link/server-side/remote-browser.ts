import { Effect } from "effect";
import { BrowserServiceError } from "../../../application/browser/browser-service-error";
import type { BrowserService } from "../../../application/browser/browser-service-types";
import { HostOperationError, keepOr } from "../../../effect/host-errors";
import type { RunnerPort } from "../../../ports/runner-port";
import type { SessionHtmlPreviewStorePort } from "../../../ports/session-html-preview-store-port";

/** The browser tabs of the runner that server use cases reach. */
export type RemoteBrowserTabs = Pick<BrowserService, "closeOwnerTabs" | "removeWorkspace">;

/** The HTML previews of the runner that workspace removal reaches. */
export type RemoteHtmlPreviews = Pick<SessionHtmlPreviewStorePort, "removeWorkspace">;

// A browser error of the runner keeps its code, so a tool result names it. Another failure, such
// as a broken link, fails the browser action.
const asBrowserError = (operation: string) =>
  keepOr(
    BrowserServiceError,
    (failure) =>
      new BrowserServiceError({
        code: "browser_action_failed",
        operation,
        message: failure.message,
        cause: failure,
      }),
  );

/** The browser of the runner. Only the runner holds the engine and the tabs. */
export const createRemoteBrowserTabs = (runner: RunnerPort): RemoteBrowserTabs => ({
  // The runner counts the closed tabs, so the server reports each one after the result.
  closeOwnerTabs: (owner, onClosed) =>
    runner.invoke("browser.closeOwnerTabs", { owner }).pipe(
      Effect.mapError(asBrowserError("browser.closeOwnerTabs")),
      Effect.map(({ closed, closedCount }) => {
        for (let index = 0; index < closedCount; index += 1) onClosed?.();
        return closed;
      }),
    ),
  removeWorkspace: (workspaceId) =>
    runner
      .invoke("browser.removeWorkspace", { workspaceId })
      .pipe(Effect.asVoid, Effect.mapError(asBrowserError("browser.removeWorkspace"))),
});

/** The HTML previews of the runner. Only the runner reads the preview files and keeps them. */
export const createRemoteHtmlPreviews = (runner: RunnerPort): RemoteHtmlPreviews => ({
  removeWorkspace: (workspaceId) =>
    runner.invoke("htmlPreviews.removeWorkspace", { workspaceId }).pipe(
      Effect.asVoid,
      // Workspace removal reads only the message of the failure.
      Effect.mapError(
        (failure) =>
          new HostOperationError({
            operation: "htmlPreviews.removeWorkspace",
            message: failure.message,
            cause: failure,
          }),
      ),
    ),
});
