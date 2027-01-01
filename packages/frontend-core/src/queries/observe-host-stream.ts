import type { ClientConnection } from "../connection/client-connection";
import { errorMessage } from "../lib/errors";
import {
  CONNECTION_RECONNECTED_EVENT_KIND,
  type ConnectionControlEvent,
  isConnectionControlEvent,
} from "../recovery/connection-control-events";

/**
 * Listens to one event stream of the host. `onMissedEvents` runs after a reconnect that lost
 * events. A failed subscription shows a warning, because the views then stop updating live. Returns
 * the unsubscribe.
 */
export const observeHostStream = <Event extends object>(
  { feedback }: Pick<ClientConnection, "feedback">,
  {
    subscribe,
    onEvent,
    onMissedEvents,
    warning,
  }: {
    subscribe: (
      listener: (event: Event | ConnectionControlEvent) => void | Promise<void>,
    ) => Promise<() => void>;
    onEvent: (event: Event) => void | Promise<void>;
    onMissedEvents: () => void | Promise<void>;
    warning: { id: string; title: string };
  },
): (() => void) => {
  let closed = false;
  let stop: (() => void) | null = null;
  void subscribe((event) => {
    if (closed) return;
    if (!isConnectionControlEvent(event)) return onEvent(event);
    if (event.kind === CONNECTION_RECONNECTED_EVENT_KIND && event.missedEvents)
      return onMissedEvents();
  })
    .then((unsubscribe) => {
      if (closed) unsubscribe();
      else stop = unsubscribe;
    })
    .catch((cause: unknown) => {
      if (closed) return;
      feedback.show("warning", warning.title, {
        id: warning.id,
        description: `${errorMessage(cause)} Reload OpenDucktor to try again.`,
        duration: Number.POSITIVE_INFINITY,
      });
    });
  return () => {
    closed = true;
    stop?.();
  };
};
