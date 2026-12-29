import type {
  NotificationCursor,
  NotificationHealth,
  NotificationStreamFrame,
} from "@openducktor/contracts";

type Listener = {
  onFrame(frame: NotificationStreamFrame): void;
  onFailure(cause: unknown): void;
};

/** Keep the cursor and the health so new consumers can join the shared connection. */
export const createNotificationFrameRelay = () => {
  const listeners = new Set<Listener>();
  const health = new Map<string, NotificationHealth>();
  let cursor: NotificationCursor | null = null;
  const deliver = (listener: Listener, frame: NotificationStreamFrame) => {
    try {
      listener.onFrame(structuredClone(frame));
    } catch (cause) {
      listeners.delete(listener);
      listener.onFailure(cause);
    }
  };
  return {
    hasListeners: () => listeners.size > 0,
    accept(frame: NotificationStreamFrame) {
      const copy = structuredClone(frame);
      cursor = copy.cursor;
      if (copy.type === "attached") {
        health.clear();
        for (const value of copy.health) health.set(`${value.scope}:${value.source}`, value);
      } else if (copy.type === "health") {
        const key = `${copy.health.scope}:${copy.health.source}`;
        if (copy.health.message === null) health.delete(key);
        else health.set(key, copy.health);
      }
      // oxlint-disable-next-line unicorn/no-useless-spread -- callbacks can attach or detach listeners
      for (const listener of [...listeners]) deliver(listener, copy);
    },
    fail(cause: unknown) {
      // oxlint-disable-next-line unicorn/no-useless-spread -- callbacks can attach or detach listeners
      for (const listener of [...listeners]) listener.onFailure(cause);
    },
    subscribe(onFrame: Listener["onFrame"], onFailure: Listener["onFailure"]) {
      const listener = { onFrame, onFailure };
      listeners.add(listener);
      if (cursor) {
        deliver(listener, {
          type: "attached",
          reason: "new",
          cursor,
          health: [...health.values()],
        });
      }
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
