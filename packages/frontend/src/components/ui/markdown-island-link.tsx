import { type ReactElement, type ReactNode, useEffect, useRef } from "react";

const forwardToLink = (event: Event): void => {
  if (!(event instanceof MouseEvent) || !(event.currentTarget instanceof Element)) return;
  const anchor = event.currentTarget.closest("a");
  if (!anchor) return;
  event.preventDefault();
  event.stopPropagation();
  anchor.dispatchEvent(
    new MouseEvent(event.type, {
      bubbles: true,
      cancelable: true,
      button: event.button,
      buttons: event.buttons,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    }),
  );
};

/**
 * Words mounts image islands in React portals, so their mouse events skip the view's handlers.
 * A mouse event in a linked image goes to its link again, from the link element, with the same
 * button and keys. A plain left click on an unlinked image forwards to `onImageClick` so the view
 * can open the image lightbox across the portal boundary.
 */
export function IslandLink({
  children,
  onImageClick,
}: {
  children: ReactNode;
  onImageClick: (image: HTMLImageElement) => void;
}): ReactElement {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const handleClick = (event: Event): void => {
      if (!(event instanceof MouseEvent) || !(event.currentTarget instanceof Element)) return;
      if (event.currentTarget.closest("a")) {
        forwardToLink(event);
        return;
      }
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      if (event.target instanceof HTMLImageElement && event.target.closest("a") === null) {
        onImageClick(event.target);
      }
    };
    element.addEventListener("click", handleClick);
    element.addEventListener("auxclick", forwardToLink);
    element.addEventListener("contextmenu", forwardToLink);
    return () => {
      element.removeEventListener("click", handleClick);
      element.removeEventListener("auxclick", forwardToLink);
      element.removeEventListener("contextmenu", forwardToLink);
    };
  }, [onImageClick]);

  return <span ref={ref}>{children}</span>;
}
