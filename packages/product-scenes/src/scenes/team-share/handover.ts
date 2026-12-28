// The motion of the file between the two checkouts. The card of the file rises over the window of
// Sam, folds into its pill, and goes to the start of the line. git push takes the pill to the
// remote branch, where it stays. git pull takes a copy to the end of the line and down into the
// window of Maya, whose edge glows when the file lands. The line fills behind the pill. Where the
// two windows do not fit side by side, the view pans to the window of Maya with the copy.
import { all, must } from "../../motion/dom";
import { designPixel, fadeIn } from "../../motion/effects";
import { gsap } from "../../motion/gsap";
import { offsetIn, type Point } from "../../motion/offset";
import type { Scene } from "../../motion/scene";
import { EASE } from "../../motion/tokens";
import type { Person } from "./sample";

/** Seconds of each part of the way of the file. */
const RISE = 0.45;
const FOLD = 0.5;
const PUSH = 0.7;
const PULL = 0.75;
const LAND = 0.4;

/** The opacity of the window of the person who does not work now, as view.css sets it. */
const AWAY = 0.5;

/** The box of an element in `root`. */
type Box = Point & { width: number; height: number };

type HandoverSteps = {
  /** Build time: Sam works, and the file is not saved yet. */
  reset: () => void;
  /** The card of the file rises over the window of Sam at `at`. Returns the end time. */
  rise: (at: number) => number;
  /** The card folds into its pill and goes to the start of the line. Returns the end time. */
  fold: (at: number) => number;
  push: (at: number) => number;
  /** git pull: the copy lands in the window of Maya, who works from then on. Returns the end time. */
  pull: (at: number) => number;
};

/** The way of the shared file in the root `root` of the view. */
export function handover(scene: Scene, root: HTMLElement): HandoverSteps {
  const file = must(root, "[data-shared-file]");
  const card = must(file, "[data-file-card]");
  const pill = must(file, "[data-file-pill]");
  const lines = all(card, "[data-file-line]");
  const pulled = must(root, "[data-pulled-file]");
  const line = must(root, "[data-git-line]");
  const world = must(root, "[data-world]");
  const glow = must(root, '[data-checkout="maya"] [data-glow]');
  const window = (person: Person): HTMLElement => must(root, `[data-checkout="${person}"]`);
  const label = (person: Person): HTMLElement => must(root, `[data-person="${person}"]`);
  const step = (name: "push" | "pull"): HTMLElement => must(line, `[data-git-step="${name}"]`);

  const boxOf = (element: HTMLElement): Box => ({
    ...offsetIn(element, root),
    width: element.offsetWidth,
    height: element.offsetHeight,
  });
  /** The offset of the middle of the pill at the start or at the end of the line from its place. */
  const lineEnd = (end: "start" | "end"): number => {
    const half = (line.offsetWidth - pill.offsetWidth) / 2;
    return end === "start" ? -half : half;
  };

  /** The person works: the window and the label of the other person dim. */
  const setWorking = (person: Person): void => {
    for (const other of ["sam", "maya"] as const) {
      window(other).toggleAttribute("data-away", other !== person);
      label(other).toggleAttribute("data-away", other !== person);
    }
  };

  /** The line fills behind the pill, and the name of the Git command shows. */
  const travel = (
    element: HTMLElement,
    name: "push" | "pull",
    from: number,
    to: number,
    duration: number,
  ): void => {
    const fill = must(step(name), "[data-git-fill]");
    const command = must(step(name), "[data-git-label]");
    command.hidden = false;
    fill.hidden = false;
    scene.run(fadeIn(command, 0.25));
    scene.run(gsap.fromTo(fill, { scaleX: 0 }, { scaleX: 1, duration, ease: EASE.travel }));
    scene.run(gsap.fromTo(element, { x: from }, { x: to, duration, ease: EASE.travel }));
  };

  const reset = (): void => {
    setWorking("sam");
    root.dataset.side = "sam";
    // The pill keeps its box, because the fold measures it before it shows.
    gsap.set(pill, { autoAlpha: 0 });
    card.hidden = true;
    pulled.hidden = true;
    for (const name of ["push", "pull"] as const) {
      must(step(name), "[data-git-fill]").hidden = true;
      must(step(name), "[data-git-label]").hidden = true;
    }
  };

  const rise = (at: number): number => {
    scene.at(at, () => {
      const unit = designPixel(root);
      const from = boxOf(window("sam"));
      const place = offsetIn(file, root);
      card.hidden = false;
      const x = from.x + (from.width - card.offsetWidth) / 2 - place.x - card.offsetLeft;
      const y = from.y + (from.height - card.offsetHeight) / 2 - place.y - card.offsetTop;
      gsap.set(file, { x, y });
      scene.run(
        gsap
          .timeline()
          .fromTo(card, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.2, ease: EASE.gentle }, 0)
          .fromTo(
            card,
            { scale: 0.94, y: 26 * unit },
            { scale: 1, y: 0, duration: RISE, ease: EASE.arrive },
            0,
          )
          .fromTo(
            lines,
            { autoAlpha: 0 },
            { autoAlpha: 1, duration: 0.2, stagger: 0.03, ease: EASE.gentle },
            0.1,
          ),
      );
    });
    return at + RISE + 0.2;
  };

  const fold = (at: number): number => {
    scene.at(at, () => {
      const unit = designPixel(root);
      const { offsetWidth: width, offsetHeight: height } = card;
      const top = pill.offsetTop - card.offsetTop;
      const right = width - pill.offsetWidth;
      const bottom = height - top - pill.offsetHeight;
      // The clip takes the card to the shape of the pill, whose icon and name have the same place.
      scene.run(
        gsap.fromTo(
          card,
          {
            clipPath: `inset(${-40 * unit}px ${-60 * unit}px ${-90 * unit}px ${-60 * unit}px round 0px)`,
          },
          { clipPath: "inset(0px 0px 0px 0px round 14px)", duration: 0.08, ease: EASE.steady },
        ),
      );
      scene.run(
        gsap
          .timeline()
          .to(
            card,
            {
              clipPath: `inset(${top}px ${right}px ${bottom}px 0px round ${pill.offsetHeight / 2}px)`,
              duration: FOLD * 0.6,
              ease: EASE.move,
            },
            0.08,
          )
          .to(file, { x: lineEnd("start"), y: 0, duration: FOLD, ease: EASE.travel }, 0.12),
      );
    });
    const folded = at + 0.08 + FOLD * 0.6;
    scene.at(folded, () => {
      card.hidden = true;
      gsap.set(pill, { clearProps: "opacity,visibility" });
    });
    return at + 0.12 + FOLD;
  };

  const push = (at: number): number => {
    scene.at(at, () => travel(file, "push", lineEnd("start"), 0, PUSH));
    return at + PUSH;
  };

  const pull = (at: number): number => {
    scene.at(at, () => {
      pulled.hidden = false;
      travel(pulled, "pull", 0, lineEnd("end"), PULL);
      const pan = Number(getComputedStyle(root).getPropertyValue("--pan")) * designPixel(root);
      if (pan > 0) {
        scene.run(gsap.fromTo(world, { x: 0 }, { x: -pan, duration: PULL, ease: EASE.travel }));
        // The fade of the view changes its side with the pan.
        scene.run(
          gsap.fromTo(
            root,
            { "--fade-left": 0, "--fade-right": 1 },
            { "--fade-left": 1, "--fade-right": 0, duration: PULL, ease: EASE.travel },
          ),
        );
      }
      scene.run(
        gsap
          .timeline()
          .fromTo(
            window("sam"),
            { opacity: 1 },
            { opacity: AWAY, duration: PULL * 0.7, ease: EASE.fade },
            0,
          )
          .fromTo(
            window("maya"),
            { opacity: AWAY },
            { opacity: 1, duration: PULL * 0.7, ease: EASE.fade },
            PULL * 0.3,
          ),
      );
    });
    const arrived = at + PULL;
    scene.at(arrived, () => {
      setWorking("maya");
      root.dataset.side = "maya";
      gsap.set([world, window("sam"), window("maya")], { clearProps: "transform,opacity" });
      gsap.set(root, { clearProps: "--fade-left,--fade-right" });
      const target = window("maya");
      const place = offsetIn(pulled, root);
      const box = boxOf(target);
      scene.run(
        gsap
          .timeline()
          .to(
            pulled,
            {
              x: `+=${box.x + box.width / 2 - place.x}`,
              y: box.y + box.height * 0.42 - place.y,
              scale: 0.7,
              duration: LAND,
              ease: EASE.exit,
            },
            0,
          )
          .to(pulled, { autoAlpha: 0, duration: 0.14, ease: EASE.fade }, LAND - 0.14),
      );
    });
    const landed = arrived + LAND;
    scene.at(landed, () => {
      scene.run(
        gsap
          .timeline()
          .fromTo(glow, { opacity: 0 }, { opacity: 1, duration: 0.14, ease: EASE.enter }, 0)
          .to(glow, { opacity: 0, duration: 0.75, ease: EASE.gentle }, 0.2),
      );
    });
    return landed;
  };

  return { reset, rise, fold, push, pull };
}
