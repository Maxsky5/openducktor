// The navigation of the screens of MobileScreen.tsx in the display of an Android phone, as the
// native stack of react-native-screens moves them with the animations that
// apps/mobile/plugins/with-android-stack-fades.js writes. A pushed screen slides in from the right
// edge over its parent, and a pop slides it back out. A session, and each screen that a session
// opens, keeps its parent attached under it (src/navigation/android-task-stack.ts), so the parent
// stays still. The parent of another screen, such as the camera, moves aside a little. A workflow
// sheet, which the app presents as a full-screen modal on Android (fullSheetOptions of
// src/navigation/sheet-options.ts), shows at full opacity in its first frame and fades out in 20 ms.
// While the primary action of a sheet runs, the sheet is busy until it closes. A host switch
// replaces the screens at once: the root layout of src/app/_layout.tsx mounts a new navigator for
// the connection, so the next screen covers the old one in the same frame.
import { must } from "../../motion/dom";
import { fadeHide } from "../../motion/effects";
import { gsap } from "../../motion/gsap";
import type { Scene } from "../../motion/scene";
import { SLIDE_CLOSE_EASE, SLIDE_OPEN_EASE } from "./app-motion";

/**
 * Seconds of the slides: a push takes SLIDE_OPEN_MS and starts SLIDE_OPEN_LEAD_MS ahead, so its
 * first frame already moves, and a pop takes SLIDE_CLOSE_MS.
 */
export const SLIDE = { open: 0.24, lead: 0.016, close: 0.25 } as const;

/**
 * The accelerate_decelerate interpolator of Android, a cosine curve. An animation without its own
 * interpolator takes it, such as the fade of a sheet and the parent that comes back.
 */
const ANDROID_EASE = "sine.inOut";

/** How far a parent that moves aside goes to the left, in percent of its width. */
export const PARENT_SHIFT = -12;

/** Seconds that a full sheet fades out: FADE_DURATION_MS of rns_fade_out. */
export const SHEET_FADE = 0.02;

/** What the parent of a pushed screen does: it stays still, or it moves aside. */
type ParentMotion = "still" | "aside";

/** The screens of the phone in `root`, by their `data-screen` names. */
export function screens(scene: Scene, root: HTMLElement) {
  const display = must(root, "[data-display]");
  const screen = (id: string): HTMLElement => must(display, `[data-screen="${id}"]`);
  const clear = "transform,opacity,visibility";

  /** Build time: shows only the screens in `ids`. */
  const only = (...ids: string[]): void => {
    for (const element of display.querySelectorAll<HTMLElement>("[data-screen]"))
      element.hidden = !ids.includes(element.dataset.screen ?? "");
  };

  /** The place of a screen on the open slide from `from` to `to` percent, after the lead. */
  const ahead = (from: number, to: number): number =>
    gsap.utils.interpolate(from, to, gsap.parseEase(SLIDE_OPEN_EASE)(SLIDE.lead / SLIDE.open));

  /**
   * Pushes `next` over `current` at `at`. The slide starts ahead on its curve, and the rest of a
   * cubic ease out has the shape of the whole curve. Returns the end of the move.
   */
  const push = (
    current: string,
    next: string,
    at: number,
    parent: ParentMotion = "still",
  ): number => {
    const duration = SLIDE.open - SLIDE.lead;
    const shift = parent === "aside" ? PARENT_SHIFT : 0;
    scene.at(at, () => {
      const top = screen(next);
      const below = screen(current);
      top.hidden = false;
      scene.run(
        gsap.fromTo(
          top,
          { xPercent: ahead(100, 0) },
          { xPercent: 0, duration, ease: SLIDE_OPEN_EASE, clearProps: clear },
        ),
      );
      scene.run(
        gsap.fromTo(
          below,
          { xPercent: ahead(0, shift) },
          {
            xPercent: shift,
            duration,
            ease: SLIDE_OPEN_EASE,
            onComplete: () => {
              below.hidden = true;
              gsap.set(below, { clearProps: clear });
            },
          },
        ),
      );
    });
    return at + duration;
  };

  /** Pops `current` back to `previous` at `at`. Returns the end of the move. */
  const pop = (
    current: string,
    previous: string,
    at: number,
    parent: ParentMotion = "still",
  ): number => {
    scene.at(at, () => {
      const top = screen(current);
      const below = screen(previous);
      below.hidden = false;
      if (parent === "aside") {
        scene.run(
          gsap.fromTo(
            below,
            { xPercent: PARENT_SHIFT },
            { xPercent: 0, duration: SLIDE.close, ease: ANDROID_EASE, clearProps: clear },
          ),
        );
      }
      scene.run(
        gsap.to(top, {
          xPercent: 100,
          duration: SLIDE.close,
          ease: SLIDE_CLOSE_EASE,
          onComplete: () => {
            top.hidden = true;
            gsap.set(top, { clearProps: clear });
          },
        }),
      );
    });
    return at + SLIDE.close;
  };

  /** Presents the full sheet `sheet` at `at`. It shows at full opacity in its first frame. */
  const present = (sheet: string, at: number): number => {
    scene.at(at, () => {
      screen(sheet).hidden = false;
    });
    return at;
  };

  /** Closes the full sheet `sheet` at `at`: it fades out. Returns the end of the fade. */
  const dismiss = (sheet: string, at: number): number => {
    scene.at(at, () => {
      scene.run(fadeHide(screen(sheet), SHEET_FADE, ANDROID_EASE));
    });
    return at + SHEET_FADE;
  };

  /**
   * The primary action `button` of the full sheet `sheet` runs from `at`: the button shows its
   * progress, and the sheet disables its other controls, as WorkflowSheet.tsx shows `data-busy`.
   * The sheet stays busy until it closes or another step takes its place.
   */
  const busy = (sheet: string, button: HTMLElement, at: number): void =>
    scene.at(at, () => {
      button.toggleAttribute("data-loading", true);
      screen(sheet).toggleAttribute("data-busy", true);
    });

  /** Replaces `current` with `next` at once at `at`, as the app does when it switches the host. */
  const replace = (current: string, next: string, at: number): number => {
    scene.at(at, () => {
      screen(next).hidden = false;
      screen(current).hidden = true;
    });
    return at;
  };

  /** Sets the color of the status bar icons at `at`. */
  const bar = (colors: "dark" | "light", at: number): void =>
    scene.at(at, () => {
      display.dataset.bar = colors;
    });

  return { screen, only, push, pop, present, dismiss, busy, replace, bar };
}
