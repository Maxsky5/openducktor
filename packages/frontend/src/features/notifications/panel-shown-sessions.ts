import type { NotificationNavigationTarget } from "@openducktor/contracts";
import { useEffect } from "react";

/** The external session IDs that a side panel shows now, with the count of panels for each. */
const shown = new Map<string, number>();

/**
 * True when a side panel shows the session of a notification. Its in-app toast would cover the
 * panel and repeat what the panel shows.
 */
export const isShownInPanel = (target: NotificationNavigationTarget): boolean =>
  "session" in target && shown.has(target.session.externalSessionId);

/** Tells the in-app notifications that a side panel shows a session while `isShown` is true. */
export const usePanelShownSession = (externalSessionId: string | null, isShown: boolean): void => {
  useEffect(() => {
    if (externalSessionId === null || !isShown) return;
    shown.set(externalSessionId, (shown.get(externalSessionId) ?? 0) + 1);
    return () => {
      const count = shown.get(externalSessionId) ?? 0;
      if (count <= 1) shown.delete(externalSessionId);
      else shown.set(externalSessionId, count - 1);
    };
  }, [externalSessionId, isShown]);
};
