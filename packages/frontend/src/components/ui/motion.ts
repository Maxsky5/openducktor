import { MOTION_EASE_OUT_POINTS } from "@openducktor/theme/session-list-motion";

export { MOTION_EASE_OUT_POINTS };

/** The same curve as a CSS easing. The Web Animations API cannot read a CSS variable. */
export const MOTION_EASE_OUT = `cubic-bezier(${MOTION_EASE_OUT_POINTS.join(", ")})`;

/** True when the reader asks for less motion, so JavaScript motion does not start. */
export const prefersReducedMotion = (): boolean =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;
