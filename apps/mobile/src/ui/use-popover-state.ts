import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

type Card<Placement> = {
  token: number;
  ownerKey: string | undefined;
  placement: Placement | null;
  phase: "measuring" | "open" | "closing" | "hidden";
};

type PopoverOptions = {
  ownerKey?: string | undefined;
  nativeModal: boolean;
  onOpenChange?: ((open: boolean) => void) | undefined;
};

export type PopoverState<Placement> = {
  begin: () => { isCurrent: () => boolean; open: (placement: Placement) => void };
  /** Includes the interval between a swipe and the native measurement. */
  active: boolean;
  /** Discard a pending measurement, open card or queued selection. */
  cancel: () => void;
  view: {
    placement: Placement | null;
    closing: boolean;
    /** On iOS the modal stays mounted after the fade until UIKit confirms dismissal. */
    mounted: boolean;
    /** Android runs the selection when the fade starts. iOS waits for dismissal. */
    close: (after?: () => void) => void;
    hide: () => void;
    dismissed: () => void;
  };
};

export function usePopoverState<Placement>({
  ownerKey,
  nativeModal,
  onOpenChange,
}: PopoverOptions): PopoverState<Placement> {
  const [card, setCard] = useState<Card<Placement> | null>(null);
  const request = useRef(0);
  const afterClose = useRef<(() => void) | null>(null);
  const notify = useRef(onOpenChange);
  useLayoutEffect(() => {
    notify.current = onOpenChange;
  }, [onOpenChange]);

  const invalidate = useCallback(() => {
    request.current += 1;
    afterClose.current = null;
  }, []);
  useLayoutEffect(() => invalidate, [invalidate, ownerKey]);

  if (card && card.ownerKey !== ownerKey) {
    // Drop the old choices before React commits the replacement row and its action handler.
    setCard(null);
  }

  const begin = useCallback(() => {
    const token = ++request.current;
    setCard({ token, ownerKey, placement: null, phase: "measuring" });
    const isCurrent = () => token === request.current;
    return {
      isCurrent,
      open: (placement: Placement) => {
        if (!isCurrent()) return;
        setCard({ token, ownerKey, placement, phase: "open" });
        notify.current?.(true);
      },
    };
  }, [ownerKey]);

  const cancel = useCallback(() => {
    if (card?.token === request.current && card.phase === "open") notify.current?.(false);
    invalidate();
    setCard(null);
  }, [card, invalidate]);

  const close = useCallback(
    (after?: () => void) => {
      if (card?.phase !== "open" || card.token !== request.current) return;
      request.current += 1;
      notify.current?.(false);
      if (nativeModal && after) afterClose.current = after;
      setCard({ ...card, phase: "closing" });
      if (!nativeModal) after?.();
    },
    [card, nativeModal],
  );

  const hide = useCallback(() => {
    setCard((shown) => {
      if (shown?.phase !== "closing") return shown;
      return nativeModal ? { ...shown, placement: null, phase: "hidden" } : null;
    });
  }, [nativeModal]);

  const dismissed = useCallback(() => {
    setCard((shown) => (shown?.phase === "hidden" ? null : shown));
    const after = afterClose.current;
    afterClose.current = null;
    after?.();
  }, []);

  const view = useMemo(
    () => ({
      placement: card?.placement ?? null,
      closing: card?.phase === "closing",
      mounted: card !== null && card.phase !== "measuring",
      close,
      hide,
      dismissed,
    }),
    [card, close, dismissed, hide],
  );
  return { begin, active: card !== null, cancel, view };
}
