import { useCallback, useRef, useState } from "react";
import type { SettingsDeepLink } from "./settings-deep-link";

export type SettingsModalOpenRequest = {
  deepLink?: SettingsDeepLink;
  onOpenChange?: (open: boolean) => void;
};

type ActiveSettingsRequest = SettingsModalOpenRequest & { id: number; trigger: HTMLElement | null };

function settingsOpener(): HTMLElement | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return null;
  // Opening Settings dismisses a popover such as Run details. Its trigger stays mounted.
  const popover = active.closest<HTMLElement>('[data-slot="popover-content"]');
  if (!popover) return active;
  return document.querySelector<HTMLElement>(
    `[data-slot="popover-trigger"][aria-controls="${CSS.escape(popover.id)}"]`,
  );
}

export const useSettingsModalRequests = () => {
  const [activeRequest, setActiveRequest] = useState<ActiveSettingsRequest | null>(null);
  const activeRequestRef = useRef<ActiveSettingsRequest | null>(null);
  const requestIdRef = useRef(0);

  const openSettings = useCallback((request: SettingsModalOpenRequest = {}): void => {
    if (activeRequestRef.current) return;
    const nextRequest = {
      ...request,
      id: ++requestIdRef.current,
      trigger: settingsOpener(),
    };
    activeRequestRef.current = nextRequest;
    setActiveRequest(nextRequest);
    request.onOpenChange?.(true);
  }, []);

  const handleOpenChange = useCallback((open: boolean): void => {
    if (open) return;
    const request = activeRequestRef.current;
    activeRequestRef.current = null;
    setActiveRequest(null);
    request?.onOpenChange?.(false);
  }, []);

  return { activeRequest, openSettings, handleOpenChange };
};
