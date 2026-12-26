import type { WorkspaceSessionRefInput } from "@openducktor/contracts";
import { Effect } from "effect";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { BrowserService } from "../browser/browser-service-types";
import type { TerminalService } from "../terminals/terminal-service";
import { findSavedWorkspaceSession } from "./workspace-session-record-reader";

/**
 * Ends the terminals and the web pages of a session draft that goes away without a session. The
 * cleanup lease waits for terminals that still start, so none outlives its draft. The tools of a
 * saved session belong to that session, so the release then closes nothing and returns false.
 */
export const createWorkspaceSessionDraftRelease =
  ({
    store,
    terminals,
    browserTabs,
  }: {
    store: Pick<WorkspaceSessionStorePort, "get">;
    terminals: Pick<TerminalService, "acquireWorkspaceSessionCleanup">;
    browserTabs: Pick<BrowserService, "closeOwnerTabs">;
  }) =>
  ({ workspaceId, sessionId }: WorkspaceSessionRefInput) =>
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* findSavedWorkspaceSession(store, { workspaceId, sessionId });
        if (session !== null) return false;
        yield* terminals.acquireWorkspaceSessionCleanup({ workspaceId, sessionId });
        yield* browserTabs.closeOwnerTabs({ kind: "workspace_session", workspaceId, sessionId });
        return true;
      }),
    );

export type WorkspaceSessionDraftRelease = ReturnType<typeof createWorkspaceSessionDraftRelease>;
