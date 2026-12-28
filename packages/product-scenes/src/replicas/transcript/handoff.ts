// The motion of the handoff notice of RuntimeHandoff.tsx. The app shows and hides the notice in one
// frame. The replica opens and closes its height, so the transcript above it glides and does not
// jump.
import { must } from "../../motion/dom";
import { growIn } from "../../motion/effects";
import { gsap } from "../../motion/gsap";
import type { Scene } from "../../motion/scene";
import { EASE } from "../../motion/tokens";
import { HANDOFF_TEXT } from "./RuntimeHandoff";

/** Seconds that the notice takes to open and to close. */
const MOTION = { open: 0.28, close: 0.2 } as const;

/** The steps of the handoff notice in a session page. */
type HandoffNoticeSteps = {
  /** Build time: no other harness is selected. */
  reset: () => void;
  /** The visitor selected a model of another harness. */
  show: (at: number) => void;
  /** The visitor sent the message: the title changes, and Cancel goes. */
  send: (at: number) => void;
  /** The new harness took the message, so the notice goes. */
  settle: (at: number) => void;
};

/** The handoff notice in `root`. */
export function handoffNotice(scene: Scene, root: HTMLElement): HandoffNoticeSteps {
  const notice = must(root, "[data-handoff-notice]");
  const title = must(notice, "[data-handoff-title]");
  const cancel = must(notice, "[data-handoff-cancel]");

  const reset = (): void => {
    notice.hidden = true;
    title.textContent = HANDOFF_TEXT.pending;
    cancel.hidden = false;
  };

  const show = (at: number): void =>
    scene.at(at, () => {
      notice.hidden = false;
      scene.run(growIn(notice, MOTION.open, EASE.chat));
    });

  const send = (at: number): void =>
    scene.at(at, () => {
      title.textContent = HANDOFF_TEXT.sending;
      cancel.hidden = true;
    });

  const settle = (at: number): void =>
    scene.at(at, () => {
      notice.toggleAttribute("data-resizing", true);
      scene.run(
        gsap.to(notice, {
          height: 0,
          marginBottom: 0,
          autoAlpha: 0,
          duration: MOTION.close,
          ease: EASE.chat,
          onComplete: () => {
            notice.hidden = true;
            notice.removeAttribute("data-resizing");
            gsap.set(notice, { clearProps: "height,marginBottom,opacity,visibility" });
          },
        }),
      );
    });

  return { reset, show, send, settle };
}
