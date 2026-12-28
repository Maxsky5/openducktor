// The menus of ActionMenu.tsx and QuickActionsMenu.tsx in the display of a phone. A menu opens
// next to its trigger, as placePopover of popover-placement.ts places it: below the trigger, or
// above it when it fits only there, aligned with the trigger edge nearer to the screen edge. As
// PopoverCard of anchored-popover.tsx on Android, the card and the scrim show at once, and one
// progress fades both out on `motion.easeOutCurve` when the menu closes. A chosen action runs while
// the card fades. The progress is `--menu-progress` of the layer, and the stylesheets of the menus
// take the opacity of the card and the scrim from it.
import { must } from "../../motion/dom";
import { designPixel } from "../../motion/effects";
import { gsap } from "../../motion/gsap";
import { offsetIn } from "../../motion/offset";
import type { Scene } from "../../motion/scene";
import { APP_EASE_OUT } from "./app-motion";

/** The space between the card and the screen edges, and between the card and its trigger. */
const EDGE = 12;
const GAP = 6;

/** Seconds that the menu takes to fade out. */
export const MENU_CLOSE = 0.065;

/** The menus of the phone in `root`. */
export function menus(scene: Scene, root: HTMLElement) {
  const display = must(root, "[data-display]");
  const layerOf = (name: string): HTMLElement => must(display, `[data-menu="${name}"]`);

  /** The action `id` of the menu `name`. */
  const item = (name: string, id: string): HTMLElement =>
    must(layerOf(name), `[data-menu-item="${id}"]`);

  /** Opens the menu `name` next to the trigger that `find` returns at `at`. */
  const open = (name: string, find: () => HTMLElement, at: number): number => {
    scene.at(at, () => {
      const layer = layerOf(name);
      const card = must(layer, "[data-menu-card]");
      layer.hidden = false;
      const unit = designPixel(root);
      const trigger = find();
      const point = offsetIn(trigger, display);
      const right = point.x + trigger.offsetWidth / 2 > display.offsetWidth / 2;
      const raw = right ? point.x + trigger.offsetWidth - card.offsetWidth : point.x;
      const left = Math.min(
        Math.max(EDGE * unit, raw),
        display.offsetWidth - card.offsetWidth - EDGE * unit,
      );
      const below = point.y + trigger.offsetHeight + GAP * unit;
      const fits = below + card.offsetHeight <= display.offsetHeight - EDGE * unit;
      const top = fits ? below : point.y - GAP * unit - card.offsetHeight;
      // The stylesheet moves the card to `--menu-x` and `--menu-y`.
      layer.style.setProperty("--menu-progress", "1");
      card.style.setProperty("--menu-x", `${left}px`);
      card.style.setProperty("--menu-y", `${top}px`);
    });
    return at;
  };

  /** Closes the menu `name` at `at`, as a chosen action closes it. */
  const close = (name: string, at: number): number => {
    scene.at(at, () => {
      const layer = layerOf(name);
      scene.run(
        gsap.to(layer, {
          "--menu-progress": 0,
          duration: MENU_CLOSE,
          ease: APP_EASE_OUT,
          onComplete: () => {
            layer.hidden = true;
          },
        }),
      );
    });
    return at + MENU_CLOSE;
  };

  return { item, open, close };
}
