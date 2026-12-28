// The snooze button of a session row and its menu of SnoozeMenu.tsx. The button takes the place of
// the time while the pointer is over the row, and it stays while the menu is open. The menu opens
// at the right of the button, with the sideOffset of DropdownMenuContent, or at its left when the
// window has no room there, as Radix flips it.
import { must } from "../../motion/dom";
import { designPixel, fadeIn } from "../../motion/effects";
import { gsap } from "../../motion/gsap";
import { offsetIn, type Point } from "../../motion/offset";
import type { Scene } from "../../motion/scene";
import { EASE } from "../../motion/tokens";
import { tooltip } from "../ui/tip";
import type { Pointer } from "./cursor";
import type { SnoozeChoiceId } from "./SnoozeMenu";

/** The tooltip of the button: SESSION_SNOOZE_LABELS.snooze of session-snooze.ts. */
const SNOOZE_TIP = "Snooze session";

/** Seconds before the tooltip shows: the delay of tooltip.tsx. */
const TIP_DELAY = 0.08;

/** The space between the button and the menu: sideOffset of dropdown-menu.tsx. */
const SIDE_OFFSET = 6;

/**
 * Seconds of the fade of the menu. The menu of the app shows and goes in one frame, and this fade
 * is short enough to read the same without a hard cut in a video.
 */
const FADE = 0.08;

/** The menu template `menu` of the row `row`, from `row` of nav-list.ts, in the window `root`. */
export function snoozeMenu(
  scene: Scene,
  root: HTMLElement,
  cursor: Pointer,
  row: () => HTMLElement,
  menu: HTMLElement,
) {
  const button = (): HTMLElement => must(row(), "[data-nav-snooze-button]");
  const tip = tooltip(scene, root);
  /** The place of the tip on the button: low and right, so the alarm clock stays in view. */
  const onButton = (): Point => {
    const place = offsetIn(button(), root);
    return {
      x: place.x + button().offsetWidth * 0.7,
      y: place.y + button().offsetHeight * 0.75,
    };
  };

  /**
   * The pointer comes over the row and rests on its snooze button for `rest` seconds, then clicks
   * it, and the menu opens. Returns the click time.
   */
  const open = (at: number, travel: number, rest: number): number => {
    const reached = cursor.point(onButton, at, travel);
    scene.at(reached - 0.22, () => row().toggleAttribute("data-hover", true));
    scene.at(reached - 0.05, () => button().toggleAttribute("data-hover", true));
    scene.at(reached + TIP_DELAY, () => tip.show(button(), SNOOZE_TIP, "right"));
    const opened = cursor.click(onButton, reached + rest, 0.05);
    scene.at(opened, () => tip.hide());
    scene.at(opened + 0.03, () => {
      const trigger = button();
      trigger.toggleAttribute("data-open", true);
      root.append(menu);
      const unit = designPixel(root);
      const anchor = offsetIn(trigger, root);
      const right = anchor.x + trigger.offsetWidth + SIDE_OFFSET * unit;
      const fits = right + menu.offsetWidth <= root.clientWidth - 8 * unit;
      gsap.set(menu, {
        left: fits ? right : anchor.x - SIDE_OFFSET * unit - menu.offsetWidth,
        top: anchor.y,
      });
      scene.run(fadeIn(menu, FADE, EASE.steady));
    });
    return opened;
  };

  /**
   * The pointer moves to `choice` in `travel` seconds from `at` and clicks it, and the menu goes.
   * Returns the click time.
   */
  const pick = (choice: SnoozeChoiceId, at: number, travel: number): number => {
    const item = (): HTMLElement => must(menu, `[data-snooze-choice="${choice}"]`);
    const picked = cursor.click(item, at, travel);
    // The pointer leaves the row for the menu. The button stays while its menu is open.
    scene.at(at + travel * 0.45, () => {
      row().removeAttribute("data-hover");
      button().removeAttribute("data-hover");
    });
    scene.at(picked - 0.12, () => item().toggleAttribute("data-hover", true));
    scene.at(picked + 0.03, () => {
      button().removeAttribute("data-open");
      scene.run(
        gsap.to(menu, {
          autoAlpha: 0,
          duration: FADE,
          ease: EASE.steady,
          onComplete: () => menu.remove(),
        }),
      );
    });
    return picked;
  };

  return { open, pick };
}
