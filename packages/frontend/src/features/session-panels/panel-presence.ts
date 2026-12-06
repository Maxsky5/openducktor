import { useCallback, useState } from "react";

/** `slide` moves a panel in and out like a sheet. `instant` shows or hides it at once. */
export type PanelMotion = "slide" | "instant";

/**
 * How a panel shows on the page. An opening or closing panel slides, and the page tells the
 * controller when the slide ends.
 */
export type PanelPresence = "opening" | "open" | "closing" | "closed";

export const nextPresence = (
  current: PanelPresence,
  isOpen: boolean,
  motion: PanelMotion,
): PanelPresence => {
  if (isOpen) {
    if (current === "open" || current === "opening") return current;
    return motion === "slide" ? "opening" : "open";
  }
  if (current === "closed" || current === "closing") return current;
  return motion === "slide" ? "closing" : "closed";
};

export const settledPresence = (presence: PanelPresence): PanelPresence => {
  if (presence === "opening") return "open";
  if (presence === "closing") return "closed";
  return presence;
};

/**
 * The presence of one panel that follows `isOpen`. It shows at once on the first render and slides
 * on each later change, until the page settles the slide.
 */
/** The presence of one panel, and the callback that ends its slide. */
export type PanelPresenceState = { presence: PanelPresence; settle: () => void };

export const usePanelPresence = (isOpen: boolean): PanelPresenceState => {
  const [presence, setPresence] = useState<PanelPresence>(isOpen ? "open" : "closed");
  const next = nextPresence(presence, isOpen, "slide");
  if (next !== presence) setPresence(next);
  const settle = useCallback(() => setPresence(settledPresence), []);
  return { presence: next, settle };
};
