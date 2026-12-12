import { all, data, must } from "../../motion/dom";
import { gsap } from "../../motion/gsap";
import type { Scene } from "../../motion/scene";
import { EASE } from "../../motion/tokens";
import type { Drag } from "../shell/cursor";

/** Seconds of the widening and the narrowing of the thumb: DRAG_STRETCH_MS. */
const STRETCH = 0.16;
/** The steps of one effort slider. */
type EffortSlider = {
  /** Build time: the thumb rests on `value`. */
  reset: (value: string) => void;
  /** The tick of `value`, for the pointer. */
  tick: (value: string) => HTMLElement;
  /** The thumb, for the pointer. */
  thumb: () => HTMLElement;
  /**
   * The pointer presses the thumb to drag it from its stop to `value`: the thumb widens. Call it in
   * the start of the drag. Returns the parts of the drag that move the thumb and release it.
   */
  grab: (value: string) => Required<Pick<Drag, "onMove" | "onRelease">>;
};

/** The effort slider `track` of EffortTrack.tsx in a scene. */
export function effortSlider(scene: Scene, track: HTMLElement): EffortSlider {
  const ticks = all(track, "[data-tick]");
  const stops = ticks.map((tick) => data(tick, "tick"));
  const labels = all(track, "[data-effort-label]");
  const thumb = must(track, "[data-thumb]");
  const span = stops.length - 1;
  const indexOf = (value: string): number => {
    const index = stops.indexOf(value);
    if (index < 0) throw new Error(`The effort track has no level ${value}.`);
    return index;
  };
  /** The stop where the thumb rests at build time, before the next drag. */
  let rest = indexOf(data(must(track, "[data-effort-label][data-on]"), "effortLabel"));
  const state = { pos: rest, stretch: 0 };

  const paint = (): void => {
    track.style.setProperty("--at", String(state.pos / span));
    track.style.setProperty("--stretch", String(state.stretch));
    ticks.forEach((item, index) => item.toggleAttribute("data-filled", index < state.pos));
    labels.forEach((item, index) =>
      item.toggleAttribute("data-on", index === Math.round(state.pos)),
    );
  };

  const reset = (value: string): void => {
    rest = indexOf(value);
    state.pos = rest;
    paint();
  };

  const tick = (value: string): HTMLElement => {
    const found = ticks[indexOf(value)];
    if (!found) throw new Error(`The effort track has no level ${value}.`);
    return found;
  };

  /** The thumb widens while the pointer holds it, and narrows on release. */
  const stretch = (to: number): void =>
    scene.run(gsap.to(state, { stretch: to, duration: STRETCH, ease: EASE.chat, onUpdate: paint }));

  const grab = (value: string): Required<Pick<Drag, "onMove" | "onRelease">> => {
    const from = rest;
    const target = indexOf(value);
    if (target <= from) throw new Error(`The effort drag must move up from ${stops[from]}.`);
    rest = target;
    stretch(1);
    return {
      onMove: (progress) => {
        state.pos = from + (target - from) * progress;
        paint();
      },
      onRelease: () => stretch(0),
    };
  };

  return { reset, tick, thumb: () => thumb, grab };
}
