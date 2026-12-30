import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

type Card<Placement> = {
  token: number;
  ownerKey: string | undefined;
  placement: Placement | null;
  closing: boolean;
};

/** A recycled trigger keeps its native views, but its next owner cannot inherit an open card. */
export function usePopoverState<Placement>({
  ownerKey,
  nativeModal,
  onOpenChange,
}: {
  ownerKey?: string | undefined;
  nativeModal: boolean;
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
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
    const isCurrent = () => token === request.current;
    return {
      isCurrent,
      open: (placement: Placement) => {
        if (!isCurrent()) return;
        setCard({ token, ownerKey, placement, closing: false });
        notify.current?.(true);
      },
    };
  }, [ownerKey]);

  const cancel = useCallback(() => {
    if (card?.token === request.current) notify.current?.(false);
    invalidate();
    setCard(null);
  }, [card, invalidate]);

  const close = useCallback(
    (after?: () => void) => {
      if (!card || card.token !== request.current) return;
      request.current += 1;
      notify.current?.(false);
      if (nativeModal && after) afterClose.current = after;
      setCard({ ...card, closing: true });
      if (!nativeModal) after?.();
    },
    [card, nativeModal],
  );

  const hide = useCallback(() => {
    // Keep the iOS modal until UIKit reports dismissal. Only then can a choice open another sheet.
    setCard((shown) => {
      if (!shown?.closing) return shown;
      return nativeModal ? { ...shown, placement: null, closing: false } : null;
    });
  }, [nativeModal]);
  const dismissed = useCallback(() => {
    setCard((shown) => (shown?.placement === null ? null : shown));
    const after = afterClose.current;
    afterClose.current = null;
    after?.();
  }, []);
  const view = useMemo(
    () => ({
      placement: card?.placement ?? null,
      closing: card?.closing ?? false,
      modalMounted: nativeModal && card !== null,
      close,
      hide,
      dismissed,
    }),
    [card, close, dismissed, hide, nativeModal],
  );
  return { begin, cancel, view };
}
