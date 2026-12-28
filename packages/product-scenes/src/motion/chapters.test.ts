import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { testObserver } from "../test-support/test-observer";

// The player loads GSAP, so it loads after the browser globals exist. The first load of GSAP can
// exceed the test budget on a loaded runner, so it runs once here.
const loadModules = () => import("./chapters");
let modules: Awaited<ReturnType<typeof loadModules>>;
let native: typeof IntersectionObserver;
let Observer: ReturnType<typeof testObserver>;

beforeAll(async () => {
  GlobalRegistrator.register();
  modules = await loadModules();
  native = globalThis.IntersectionObserver;
  Observer = testObserver();
  globalThis.IntersectionObserver = Observer;
}, 5_000);
afterAll(async () => {
  globalThis.IntersectionObserver = native;
  await GlobalRegistrator.unregister();
});

/** A player with two chapters, in the document. */
function player(): HTMLElement {
  const root = document.createElement("div");
  const tab = (id: string): string =>
    `<button type="button" role="tab" id="tab-${id}" data-chapter="${id}">${id}</button>`;
  const panel = (id: string): string =>
    `<div data-chapter-panel="${id}"><p data-chapter-copy>${id}</p><div data-stage><i>${id}</i></div></div>`;
  root.innerHTML = `<div role="tablist">${tab("first")}${tab("second")}</div>${panel("first")}${panel("second")}`;
  document.body.append(root);
  return root;
}

/** Mounts `root` with a scene of one second for each chapter. Returns the timelines and the stop. */
function mount(root: HTMLElement) {
  const { mountChapters } = modules;
  const runs: gsap.core.Timeline[] = [];
  const build = (scene: { timeline: gsap.core.Timeline }): void => {
    scene.timeline.to({}, { duration: 1 });
    runs.push(scene.timeline);
  };
  const stop = mountChapters(root, new Map(["first", "second"].map((id) => [id, build])));
  return {
    runs,
    stop: () => {
      stop();
      root.remove();
    },
  };
}

const tabOf = (root: HTMLElement, id: string): HTMLElement | null =>
  root.querySelector(`[role="tab"][data-chapter="${id}"]`);
const selected = (root: HTMLElement): string | undefined =>
  root.querySelector<HTMLElement>('[aria-selected="true"]')?.dataset.chapter;

describe("mountChapters", () => {
  test("an arrow key selects the next chapter and moves the focus to its tab", () => {
    const root = player();
    const { stop } = mount(root);
    try {
      Observer.report(root, true);
      const tab = tabOf(root, "first");
      tab?.focus();
      tab?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      expect(selected(root)).toBe("second");
      expect(document.activeElement === tabOf(root, "second")).toBe(true);
      const shown = [...root.querySelectorAll<HTMLElement>("[data-chapter-panel]")].filter(
        (panel) => !panel.hidden,
      );
      expect(shown.map((panel) => panel.dataset.chapterPanel)).toEqual(["second"]);
    } finally {
      stop();
    }
  });

  test("a chapter that ends opens the next one, and plays again while the focus is on its tab", () => {
    const root = player();
    const { runs, stop } = mount(root);
    try {
      Observer.report(root, true);
      const tab = tabOf(root, "first");
      tab?.focus();
      runs.at(-1)?.progress(1);
      expect(selected(root)).toBe("first");
      expect(runs).toHaveLength(2);

      tab?.blur();
      runs.at(-1)?.progress(1);
      expect(selected(root)).toBe("second");
      expect(runs).toHaveLength(3);
    } finally {
      stop();
    }
  });

  test("each chapter gets its markup back when another chapter opens and when the player stops", () => {
    const root = player();
    const { mountChapters } = modules;
    const draw = (scene: { stage: HTMLElement; timeline: gsap.core.Timeline }): void => {
      scene.stage.textContent = "The scene draws.";
      scene.timeline.to({}, { duration: 1 });
    };
    const stop = mountChapters(root, new Map(["first", "second"].map((id) => [id, draw])));
    const stage = (id: string): string | undefined =>
      root.querySelector(`[data-chapter-panel="${id}"] [data-stage]`)?.innerHTML;
    try {
      Observer.report(root, true);
      expect(stage("first")).toBe("The scene draws.");
      tabOf(root, "second")?.click();
      expect(stage("first")).toBe("<i>first</i>");
      expect(stage("second")).toBe("The scene draws.");
    } finally {
      stop();
    }
    expect(stage("second")).toBe("<i>second</i>");
    root.remove();
  });
});
