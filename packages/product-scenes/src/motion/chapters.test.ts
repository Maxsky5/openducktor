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
    `<div data-chapter-panel="${id}"><p data-chapter-copy>${id}</p><div data-stage></div></div>`;
  root.innerHTML = `<div role="tablist">${tab("first")}${tab("second")}</div>${panel("first")}${panel("second")}`;
  document.body.append(root);
  return root;
}

describe("mountChapters", () => {
  test("a chapter that ends opens the next one, and plays again while the focus is on its tab", () => {
    const { mountChapters } = modules;
    const root = player();
    const runs: gsap.core.Timeline[] = [];
    const builder = (scene: { timeline: gsap.core.Timeline }): void => {
      scene.timeline.to({}, { duration: 1 });
      runs.push(scene.timeline);
    };
    const stop = mountChapters(
      root,
      new Map([
        ["first", builder],
        ["second", builder],
      ]),
    );
    const selected = (): string | undefined =>
      root.querySelector<HTMLElement>('[aria-selected="true"]')?.dataset.chapter;
    try {
      Observer.report(root, true);
      const tab = root.querySelector<HTMLElement>('[data-chapter="first"]');
      tab?.focus();
      runs.at(-1)?.progress(1);
      expect(selected()).toBe("first");
      expect(runs).toHaveLength(2);

      tab?.blur();
      runs.at(-1)?.progress(1);
      expect(selected()).toBe("second");
      expect(runs).toHaveLength(3);
    } finally {
      stop();
      root.remove();
    }
  });
});
