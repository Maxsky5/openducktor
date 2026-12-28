// When a page may load and play a view: the reduced motion setting of the system, the pause control
// of the header, and the distance to the screen. This module has no GSAP, so a page that plays no
// view does not load it.

/** The media query of visitors who accept motion. Every player and the page head use it. */
export const MOTION_QUERY = "(prefers-reduced-motion: no-preference)";

/**
 * A view gets its player when it is one screen height or less from the screen. The page then
 * builds only the views that the visitor comes near, and each player is ready before its view
 * shows.
 */
const NEAR_MARGIN = "100% 0px";

/** Runs `build` once, when `root` comes near the screen. Returns the function that cancels it. */
export function whenNear(root: HTMLElement, build: () => void): () => void {
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      build();
    },
    { rootMargin: NEAR_MARGIN },
  );
  observer.observe(root);
  return () => observer.disconnect();
}

const listeners = new Set<() => void>();
let paused = false;

/** True while the visitor keeps motion paused with the header control. */
export function isPausedByVisitor(): boolean {
  return paused;
}

/** Calls `listener` after each change of the pause control. Returns the unsubscribe function. */
export function onPauseChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Binds the header control that pauses every view (WCAG 2.2.2). The control shows only while the
 * visitor accepts motion. It sets data-motion on the page root, which also pauses the CSS
 * animations of the page. A page can bind more than one control, such as one in the header and one
 * in the menu of a narrow screen, and each control shows the current state. Returns the function
 * that unbinds the control.
 */
export function bindMotionControl(button: HTMLButtonElement): () => void {
  const motion = window.matchMedia(MOTION_QUERY);
  const render = (): void => {
    const label = paused ? "Play animations" : "Pause animations";
    button.setAttribute("aria-pressed", String(paused));
    button.setAttribute("aria-label", label);
    button.title = label;
    document.documentElement.dataset.motion = paused ? "paused" : "running";
  };
  const follow = (): void => {
    button.hidden = !motion.matches;
    if (motion.matches) render();
    else delete document.documentElement.dataset.motion;
  };
  const toggle = (): void => {
    paused = !paused;
    for (const listener of listeners) listener();
  };
  const stopRender = onPauseChange(render);
  button.addEventListener("click", toggle);
  motion.addEventListener("change", follow);
  follow();
  return () => {
    stopRender();
    button.removeEventListener("click", toggle);
    motion.removeEventListener("change", follow);
  };
}
