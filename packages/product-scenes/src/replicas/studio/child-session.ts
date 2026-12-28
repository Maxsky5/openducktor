// The tab of a side chat or of a subagent in the right panel of a session window, with
// ChildTab.tsx and ChildSession.tsx. A new tab joins the end of the strip and is selected at once,
// and its transcript fades in.
import { must } from "../../motion/dom";
import { fadeIn } from "../../motion/effects";
import { gsap } from "../../motion/gsap";
import type { Scene } from "../../motion/scene";
import { EASE } from "../../motion/tokens";
import { composerActivity } from "../shell/composer";
import { follow } from "../transcript/rows";
import { CHILD_TAB, type ChildState } from "./ChildTab";
import { fitStrip, selectTab } from "./side-panels";

/** fade-in-late of motion.css: the starting text waits 400 ms, then fades in over 300 ms. */
const LATE = { wait: 0.4, fade: 0.3 };

/** The steps of a child session. */
type ChildSessionSteps = {
  /** The session of the child: its transcript and its composer. */
  view: HTMLElement;
  row: (id: string) => HTMLElement;
  /** Build time: the panel has no tab of the child. `label` is the first title of the tab. */
  close: (label?: string) => void;
  /** The tab opens at `at`, on its session or on the text of a side chat that starts. */
  open: (at: number, starting?: boolean) => void;
  /** The side chat has its session at `at`, and the tab takes the title `label`. */
  started: (at: number, label: string) => void;
  /**
   * Changes the dot of the tab, and the ray of the composer. A session has no context use to show
   * until its first turn ends.
   */
  setState: (state: ChildState) => void;
};

/** The child session in the right panel of the window `root`. */
export function childSession(scene: Scene, root: HTMLElement): ChildSessionSteps {
  const strip = must(root, '[data-strip="right"]');
  const body = must(root, "[data-panel-body]");
  const tab = must(strip, `[data-ptab="${CHILD_TAB}"]`);
  const title = must(tab, "[data-ptab-label]");
  const dot = must(tab, "[data-child-dot]");
  const view = must(body, "[data-child]");
  const session = must(view, "[data-child-session]");
  const track = must(session, "[data-track]");
  const setActivity = composerActivity(session);
  const meter = must(session, "[data-meter]");
  const starting = (): HTMLElement => must(view, "[data-child-starting]");
  follow(scene, track);

  const setState = (state: ChildState): void => {
    dot.dataset.childDot = state;
    setActivity(state === "running" ? "working" : "idle");
    meter.hidden = state === "running";
  };

  const close = (label?: string): void => {
    tab.hidden = true;
    strip.removeAttribute("data-fade-start");
    if (label !== undefined) title.textContent = label;
    setState("running");
  };

  const open = (at: number, starts = false): void => {
    scene.at(at, () => {
      tab.hidden = false;
      selectTab(strip, body, CHILD_TAB);
      fitStrip(strip);
      session.hidden = starts;
      if (starts) {
        const text = starting();
        text.hidden = false;
        gsap.set(text, { autoAlpha: 0 });
      } else {
        scene.run(fadeIn(track, 0.25));
      }
    });
    if (starts) scene.at(at + LATE.wait, () => scene.run(fadeIn(starting(), LATE.fade, EASE.chat)));
  };

  const started = (at: number, label: string): void =>
    scene.at(at, () => {
      starting().hidden = true;
      session.hidden = false;
      title.textContent = label;
      fitStrip(strip);
      scene.run(fadeIn(track, 0.25));
    });

  return {
    view,
    row: (id) => must(track, `[data-row="${id}"]`),
    close,
    open,
    started,
    setState,
  };
}
