import { Effect } from "effect";
import type { BrowserOwnerAccess } from "../../../application/browser/browser-owner-access";
import { BrowserServiceError } from "../../../application/browser/browser-service-error";
import { keepOr } from "../../../effect/host-errors";
import type { ServerRequestPort } from "../../../ports/server-request-port";

/**
 * The server check of a browser tab owner. The server reads the task or Workspace Session, and
 * refuses a missing or archived owner with a `BrowserServiceError`. Another failure, such as a
 * broken link, makes the owner unavailable.
 */
export const createServerBrowserOwnerAccess = (server: ServerRequestPort): BrowserOwnerAccess => ({
  requireOwner: (owner, operation, draft) =>
    server.request("owner.read", { subject: "tab_owner", owner, operation, draft }).pipe(
      Effect.asVoid,
      Effect.mapError(
        keepOr(
          BrowserServiceError,
          (failure) =>
            new BrowserServiceError({
              code: "browser_owner_unavailable",
              operation,
              message: `Could not check the owner of the tab: ${failure.message}`,
              cause: failure,
            }),
        ),
      ),
    ),
});
