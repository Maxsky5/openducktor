import type { QueryClient } from "@tanstack/react-query";
import { connectionOf } from "../connection/client-connection";
import { errorMessage } from "../lib/errors";
import { CONNECTION_RECONNECTED_EVENT_KIND } from "../recovery/connection-control-events";
import { refreshWorkspaceRoutines } from "./routines";
import { updateWorkspaceSessionQueries, workspaceSessionQueryKeys } from "./workspace-sessions";
import {
  invalidateSessionDirectory,
  invalidateWorkspaceSessionDirectoryEntry,
} from "./session-directory";

type StatusListener = (error: string | null) => void;
type Subscription = {
  listeners: Set<StatusListener>;
  error: string | null;
  closed: boolean;
  failed: boolean;
  stop?: () => void;
};

const subscriptions = new WeakMap<QueryClient, Subscription>();

/** One ordered metadata subscription updates each shared query cache. */
export const observeWorkspaceSessionRecords = (
  queryClient: QueryClient,
  onStatus: StatusListener,
): (() => void) => {
  let subscription = subscriptions.get(queryClient);
  if (!subscription) {
    subscription = {
      listeners: new Set(),
      error: null,
      closed: false,
      failed: true,
    };
    subscriptions.set(queryClient, subscription);
  }
  const current = subscription;
  current.listeners.add(onStatus);
  onStatus(current.error);
  const report = (error: string | null): void => {
    if (current.closed) return;
    current.error = error;
    for (const listener of current.listeners) listener(error);
  };
  if (current.failed) {
    current.failed = false;
    void connectionOf(queryClient)
      .host.subscribeWorkspaceSessionUpdates((event) => {
        if (current.closed) return;
        if ("__openducktorConnectionControl" in event) {
          // A stream warning is a lost host connection. The host connection state shows it, and
          // the reconnect reads again what the stream missed.
          if (event.kind === CONNECTION_RECONNECTED_EVENT_KIND && event.missedEvents) {
            void queryClient.invalidateQueries({
              queryKey: workspaceSessionQueryKeys.all,
              refetchType: "all",
            });
            void queryClient.invalidateQueries({
              queryKey: ["workspace-session-archive-preview"],
            });
            void invalidateSessionDirectory(queryClient);
          }
          return;
        }
        const previous = updateWorkspaceSessionQueries(
          queryClient,
          event.workspaceId,
          event.session,
        );
        // A Routine run links to its session, or to the archived session.
        const { archivedAt } = event.session;
        if (previous ? previous.archivedAt !== archivedAt : archivedAt !== null)
          void refreshWorkspaceRoutines(queryClient, event.workspaceId);
        void invalidateWorkspaceSessionDirectoryEntry(
          queryClient,
          event.workspaceId,
          previous,
          event.session,
        );
      })
      .then((stop) => {
        if (current.closed) stop();
        else {
          current.stop = stop;
          report(null);
        }
      })
      .catch((cause: unknown) => {
        current.failed = true;
        report(errorMessage(cause));
      });
  }
  return () => {
    current.listeners.delete(onStatus);
    if (current.listeners.size > 0) return;
    current.closed = true;
    current.stop?.();
    subscriptions.delete(queryClient);
  };
};
