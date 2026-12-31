import { afterAll, beforeAll, expect, test } from "bun:test";
import { createTestWebView, serveFixturePage } from "../browser-fixture-page.test-support";

type RowFrame = { top: number; opacity: number; shown: boolean; zIndex: string };
type Frame = {
  rows: RowFrame[];
  groupTop: number | null;
  groupOpacity: number | null;
  time: number;
};
type Groups = Partial<Record<"needs_you" | "running" | "recent" | "snoozed", string[]>>;

let view: Bun.WebView;
let app: Bun.Server<unknown>;

// The page has no Tailwind build. These rules give the list the layout that the motion needs.
const PAGE_STYLES = `
  :root { --color-sidebar: rgb(1, 2, 3); }
  body { margin: 0; width: 280px; font: 13px/20px sans-serif; }
  ul { margin: 0; padding: 0; list-style: none; }
  button { display: block; width: 100%; padding: 4px; text-align: left; }
  .relative { position: relative; }
  .flex { display: flex; }
  .flex-col { flex-direction: column; }
  .pb-4 { padding-bottom: 16px; }
  .isolate { isolation: isolate; }
  .absolute { position: absolute; }
  .inset-0 { inset: 0; }
  .-z-10 { z-index: -10; }
  .pointer-events-none { pointer-events: none; }
  .list-none { list-style: none; }
`;

// CI runners can ask for reduced motion. The page sets the preference of each test.
const MOTION_PREFERENCE = `
  window.reduceMotion = false;
  const matchSystemMedia = window.matchMedia.bind(window);
  window.matchMedia = (query) =>
    query.includes('prefers-reduced-motion')
      ? { media: query, matches: query.includes('reduce') === window.reduceMotion,
          addEventListener() {}, removeEventListener() {} }
      : matchSystemMedia(query);
`;

// Each frame of a change: the copies of one session, and the top of one group.
const SAMPLER = `
  window.sample = async (title, group, change, delayed, milliseconds) => {
    const frame = () => ({
      rows: [...document.querySelectorAll('li')]
        .filter((row) => row.querySelector('button')?.getAttribute('aria-label')?.includes(title))
        .map((row) => {
          const style = getComputedStyle(row);
          return {
            top: row.getBoundingClientRect().top,
            opacity: Number(style.opacity),
            shown: style.visibility !== 'hidden' && !row.closest('[inert]'),
            zIndex: style.zIndex,
          };
        }),
      groupTop: document.querySelector('section[aria-label="' + group + '"]')?.getBoundingClientRect().top ?? null,
      groupOpacity: (() => {
        const section = document.querySelector('section[aria-label="' + group + '"]');
        return section ? Number(getComputedStyle(section).opacity) : null;
      })(),
    });
    const start = performance.now();
    const at = () => ({ ...frame(), time: performance.now() - start });
    const frames = [at()];
    setSessionGroups(change);
    // A slow frame can skip the end of a fade. Sample it before the finish handler removes the copy.
    for (const animation of document.getAnimations()) {
      if (!animation.effect.target.inert) continue;
      animation.addEventListener('finish', () => frames.push(at()), { capture: true });
    }
    if (delayed) setTimeout(() => setSessionGroups(delayed.groups), delayed.after);
    // A slow computer can start the motion late, so the last frame waits for its end.
    const moves = () => document.getAnimations().some(({ playState }) => playState === 'running');
    while (performance.now() - start < milliseconds || moves()) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      frames.push(at());
    }
    return frames;
  };
`;

// The number of times that a change reads a place or a style after a write that makes it stale.
// Each of these reads forces the browser to lay out the list again.
const FORCED_LAYOUT_COUNTER = `
  window.countForcedLayouts = (change) => {
    let stale = false;
    let forced = 0;
    const write = () => { stale = true; };
    const read = () => { if (stale) forced += 1; stale = false; };
    const restores = [];
    const watch = (owner, name, before) => {
      const original = Object.getOwnPropertyDescriptor(owner, name);
      const key = original.get ? 'get' : 'value';
      const run = original[key];
      Object.defineProperty(owner, name, {
        ...original,
        [key](...args) { before(); return run.apply(this, args); },
      });
      restores.push(() => Object.defineProperty(owner, name, original));
    };
    watch(Element.prototype, 'animate', write);
    watch(Element.prototype, 'remove', write);
    watch(Element.prototype, 'append', write);
    watch(Animation.prototype, 'cancel', write);
    watch(Element.prototype, 'getBoundingClientRect', read);
    watch(HTMLElement.prototype, 'offsetLeft', read);
    watch(HTMLElement.prototype, 'offsetTop', read);
    watch(window, 'getComputedStyle', read);
    try { change(); } finally { for (const restore of restores) restore(); }
    return forced;
  };
`;

// The test measures the motion, so the browser starts before it.
beforeAll(async () => {
  app = await serveFixturePage(
    new URL(
      "../../../frontend/src/components/layout/sidebar/session-navigation-motion.fixture.tsx",
      import.meta.url,
    ),
    `<style>${PAGE_STYLES}</style><script>${MOTION_PREFERENCE}${SAMPLER}${FORCED_LAYOUT_COUNTER}</script>`,
  );
  view = createTestWebView();
}, 30_000);

afterAll(() => {
  view.close();
  void app.stop();
});

/** Opens the list with `groups`, as the initial read. */
const openGroups = async (groups: Groups, height?: number): Promise<void> => {
  const url = new URL(app.url);
  url.searchParams.set("groups", JSON.stringify(groups));
  if (height !== undefined) url.searchParams.set("height", String(height));
  await view.navigate(url.href);
  // The fixture sets `setSessionGroups` when it renders the list.
  await view.scrollTo('section[aria-label="Needs you"]', { timeout: 3_000 });
};

/** Opens the list with `groups`, then records the frames of `change`. */
const sample = async (
  groups: Groups,
  title: string,
  group: string,
  change: Groups,
  delayed?: { groups: Groups; after: number },
  prepare?: string,
): Promise<Frame[]> => {
  await openGroups(groups);
  if (prepare) await view.evaluate(prepare);
  return view.evaluate(
    `sample(${JSON.stringify(title)}, ${JSON.stringify(group)}, ${JSON.stringify(change)}, ${JSON.stringify(delayed ?? null)}, 700)`,
  );
};

const shownCopies = (frame: Frame): RowFrame[] => frame.rows.filter((row) => row.shown);

test("a session that changes its group moves above the others and never hides", async () => {
  const frames = await sample(
    { running: ["alpha", "beta"], recent: ["gamma", "delta", "epsilon"] },
    "Chat delta",
    "Recent",
    { running: ["delta", "alpha", "beta"], recent: ["gamma", "epsilon"] },
  );
  const from = frames[0]!.rows[0]!.top;
  const tops = frames.map((frame) => {
    const copies = shownCopies(frame);
    // One copy shows in each frame, at full strength.
    expect(copies).toHaveLength(1);
    expect(copies[0]!.opacity).toBeGreaterThan(0.95);
    return copies[0]!.top;
  });
  const to = tops.at(-1)!;
  expect(to).toBeLessThan(from);
  // The row passes through its way up, and it never goes back. A jump has no frame between the two
  // places. A slow runner can draw only one or two of them.
  const moving = frames.filter((_, index) => tops[index]! < from - 1 && tops[index]! > to + 1);
  expect(moving.length).toBeGreaterThan(0);
  for (let index = 1; index < tops.length; index += 1) {
    expect(tops[index]!).toBeLessThanOrEqual(tops[index - 1]! + 0.5);
  }
  // It is above the rows that it crosses while it moves, and it lands at its place in the list.
  expect(moving.every((frame) => shownCopies(frame)[0]!.zIndex === "10")).toBe(true);
  expect(shownCopies(frames.at(-1)!)[0]!.zIndex).toBe("auto");
  expect(frames.at(-1)!.rows).toHaveLength(1);
}, 20_000);

test("a session that changes its group back during its move turns around and stays visible", async () => {
  const frames = await sample(
    { running: ["alpha"], recent: ["beta", "gamma"] },
    "Chat alpha",
    "Recent",
    { recent: ["alpha", "beta", "gamma"] },
    { groups: { running: ["alpha"], recent: ["beta", "gamma"] }, after: 120 },
  );
  for (const frame of frames) {
    const copies = shownCopies(frame);
    expect(copies).toHaveLength(1);
    expect(copies[0]!.opacity).toBeGreaterThan(0.95);
  }
  const tops = frames.map((frame) => shownCopies(frame)[0]!.top);
  expect(Math.max(...tops)).toBeGreaterThan(tops[0]! + 5);
  expect(tops.at(-1)!).toBeCloseTo(tops[0]!, 0);
  expect(frames.at(-1)!.rows).toHaveLength(1);
}, 20_000);

test("a group that leaves fades out at its place while its last session moves away", async () => {
  const frames = await sample(
    { running: ["alpha", "beta"], recent: ["gamma"] },
    "Chat gamma",
    "Recent",
    { needs_you: ["gamma"], running: ["alpha", "beta"] },
  );
  const groupTop = frames[0]!.groupTop!;
  const leaving = frames.filter((frame) => frame.groupTop !== null);
  expect(leaving.length).toBeGreaterThan(1);
  for (const frame of leaving) expect(Math.abs(frame.groupTop! - groupTop)).toBeLessThan(1);
  const opacities = leaving.map((frame) => frame.groupOpacity!);
  expect(opacities.some((opacity) => opacity > 0 && opacity < 1)).toBe(true);
  for (let index = 1; index < opacities.length; index += 1) {
    expect(opacities[index]!).toBeLessThanOrEqual(opacities[index - 1]!);
  }
  expect(opacities.at(-1)!).toBeLessThan(0.5);
  expect(frames.at(-1)!.groupTop).toBeNull();
  for (const frame of frames) expect(shownCopies(frame)).toHaveLength(1);
}, 20_000);

test("two sessions that leave together fade out at their own places", async () => {
  for (const title of ["Chat beta", "Chat gamma"]) {
    const frames = await sample({ recent: ["alpha", "beta", "gamma", "delta"] }, title, "Recent", {
      recent: ["alpha", "delta"],
    });
    const top = frames[0]!.rows[0]!.top;
    const leaving = frames.slice(1).filter((frame) => frame.rows.length > 0);
    expect(leaving.length).toBeGreaterThan(1);
    for (const frame of leaving) expect(Math.abs(frame.rows[0]!.top - top)).toBeLessThan(1);
    const opacities = leaving.map((frame) => frame.rows[0]!.opacity);
    expect(opacities.some((opacity) => opacity > 0 && opacity < 1)).toBe(true);
    for (let index = 1; index < opacities.length; index += 1) {
      expect(opacities[index]!).toBeLessThanOrEqual(opacities[index - 1]!);
    }
    expect(opacities.at(-1)!).toBeLessThan(0.5);
    expect(frames.at(-1)!.rows).toHaveLength(0);
  }
}, 20_000);

test("a session that moves while it fades in shows at full strength during its move", async () => {
  const frames = await sample(
    { running: ["beta"], recent: ["gamma"] },
    "Chat alpha",
    "Recent",
    { running: ["beta"], recent: ["alpha", "gamma"] },
    { groups: { running: ["alpha", "beta"], recent: ["gamma"] }, after: 60 },
  );
  // The move starts after 60 ms. The frames after 120 ms show the move at any frame rate.
  const moving = frames.slice(0, -1).filter((frame) => frame.time > 120);
  expect(moving.length).toBeGreaterThan(10);
  for (const frame of moving) {
    const copies = shownCopies(frame);
    expect(copies).toHaveLength(1);
    expect(copies[0]!.opacity).toBeGreaterThan(0.95);
  }
}, 20_000);

test("a new session fades in after the initial read", async () => {
  const frames = await sample({ recent: ["beta"] }, "Chat alpha", "Recent", {
    recent: ["alpha", "beta"],
  });
  const opacities = frames.slice(1).map((frame) => frame.rows[0]!.opacity);
  expect(opacities[0]!).toBeLessThan(0.05);
  expect(opacities.at(-1)!).toBe(1);
  for (let index = 1; index < opacities.length; index += 1) {
    expect(opacities[index]!).toBeGreaterThanOrEqual(opacities[index - 1]!);
  }
}, 20_000);

test("a session that comes back while it fades out shows again at its place", async () => {
  const frames = await sample(
    { recent: ["alpha", "beta"] },
    "Chat alpha",
    "Recent",
    { recent: ["beta"] },
    { groups: { recent: ["alpha", "beta"] }, after: 60 },
  );
  const top = frames[0]!.rows[0]!.top;
  for (const frame of frames) {
    expect(shownCopies(frame).length).toBeLessThanOrEqual(1);
    for (const row of frame.rows) expect(Math.abs(row.top - top)).toBeLessThan(1);
  }
  const last = frames.at(-1)!;
  expect(last.rows).toHaveLength(1);
  expect(shownCopies(last)[0]!.opacity).toBe(1);
}, 20_000);

test("a session that goes to a collapsed group fades out at its place", async () => {
  const frames = await sample(
    { needs_you: ["alpha"], recent: ["beta"] },
    "Chat beta",
    "Recent",
    { needs_you: ["alpha", "beta"] },
    undefined,
    // The collapse moves the rows first. The change comes after that move.
    `(document.querySelector('section[aria-label="Needs you"] button').click(),
      new Promise((resolve) => setTimeout(resolve, 500)))`,
  );
  const top = frames[0]!.rows[0]!.top;
  const leaving = frames.slice(1).filter((frame) => frame.rows.length > 0);
  expect(leaving.length).toBeGreaterThan(1);
  for (const frame of leaving) {
    expect(shownCopies(frame)).toHaveLength(0);
    expect(Math.abs(frame.rows[0]!.top - top)).toBeLessThan(1);
  }
  expect(frames.at(-1)!.rows).toHaveLength(0);
}, 20_000);

test("a change that keeps the place of a moving session does not restart its move", async () => {
  await openGroups({ running: ["alpha", "beta"], recent: ["gamma", "delta", "epsilon"] });
  // Advance the actual move on its timeline. A delayed browser frame must not count as a restart.
  const { continued, tops } = await view.evaluate<{ continued: boolean; tops: number[] }>(`(() => {
    const row = () => document.querySelector('li button[aria-label^="Chat delta,"]').closest("li");
    const top = () => row().getBoundingClientRect().top;
    const groups = { running: ["delta", "alpha", "beta"], recent: ["gamma", "epsilon"] };
    const tops = [top()];
    setSessionGroups(groups);
    const move = row().getAnimations().find((animation) =>
      animation.effect.getKeyframes().some((frame) => frame.transform),
    );
    let continued = false;
    for (let time = 20; time < move.effect.getTiming().duration; time += 20) {
      move.currentTime = time;
      tops.push(top());
      if (time === 100) {
        setSessionGroups({ ...groups });
        continued = row().getAnimations().includes(move) && move.currentTime === time;
        tops.push(top());
      }
    }
    move.finish();
    tops.push(top());
    return { continued, tops };
  })()`);
  expect(continued).toBe(true);
  expect(tops.some((top) => top < tops[0]! && top > tops.at(-1)!)).toBe(true);
  for (let index = 1; index < tops.length; index += 1) {
    expect(tops[index]!).toBeLessThanOrEqual(tops[index - 1]! + 0.5);
  }
}, 20_000);

test("with reduced motion, a session shows at its new place at once", async () => {
  const frames = await sample(
    { running: ["alpha"], recent: ["beta"] },
    "Chat alpha",
    "Recent",
    { recent: ["alpha", "beta"] },
    undefined,
    "window.reduceMotion = true",
  );
  const to = frames.at(-1)!.rows[0]!.top;
  for (const frame of frames.slice(1)) {
    expect(frame.rows).toHaveLength(1);
    expect(frame.rows[0]!.top).toBe(to);
    expect(frame.rows[0]!.opacity).toBe(1);
  }
}, 20_000);

/** Each frame shows one copy of the session at full strength, which moves the whole way. */
const expectOneMove = (frames: Frame[]) => {
  const tops = frames.map((frame) => {
    const copies = shownCopies(frame);
    expect(copies).toHaveLength(1);
    expect(copies[0]!.opacity).toBeGreaterThan(0.95);
    return copies[0]!.top;
  });
  const from = tops[0]!;
  const to = tops.at(-1)!;
  expect(Math.abs(to - from)).toBeGreaterThan(20);
  const between = tops.filter(
    (top) => top > Math.min(from, to) + 1 && top < Math.max(from, to) - 1,
  );
  expect(between.length).toBeGreaterThan(0);
  expect(frames.at(-1)!.rows).toHaveLength(1);
};

test("the row of a task moves to Snoozed when its session snoozes", async () => {
  const frames = await sample(
    { recent: ["alpha@task-1", "beta"], snoozed: ["gamma"] },
    "Chat alpha",
    "Snoozed",
    { recent: ["beta"], snoozed: ["alpha", "gamma"] },
  );
  expectOneMove(frames);
}, 20_000);

test("a snoozed session that wakes moves back to the row of its task", async () => {
  const frames = await sample(
    { recent: ["beta"], snoozed: ["alpha", "gamma"] },
    "Chat alpha",
    "Snoozed",
    { running: ["alpha@task-1"], recent: ["beta"], snoozed: ["gamma"] },
  );
  expectOneMove(frames);
}, 20_000);

test("a new session of a task with a snoozed session fades in, and the snoozed row stays", async () => {
  const frames = await sample({ recent: ["beta"], snoozed: ["alpha"] }, "Chat delta", "Snoozed", {
    running: ["delta@task-1"],
    recent: ["beta"],
    snoozed: ["alpha"],
  });
  const opacities = frames.slice(1).map((frame) => frame.rows[0]!.opacity);
  expect(opacities[0]!).toBeLessThan(0.05);
  expect(opacities.at(-1)!).toBe(1);
  for (const frame of frames.slice(1)) expect(frame.rows).toHaveLength(1);
}, 20_000);

test("a focused session that moves out of view leaves the focus at its place and no scroll", async () => {
  const rows = Array.from({ length: 30 }, (_, index) => `row${index}`);
  await openGroups({ recent: rows }, 500);
  const result = await view.evaluate<{
    before: number;
    after: number;
    focused: string;
  }>(`(async () => {
    const list = document.getElementById("fixture");
    const button = (title) =>
      [...list.querySelectorAll("li button")].find((item) =>
        item.getAttribute("aria-label")?.startsWith(title + ","),
      );
    button("Chat row2").focus();
    const before = list.scrollTop;
    setSessionGroups({ recent: ${JSON.stringify(rows)}.filter((id) => id !== "row2"), snoozed: ["row2"] });
    await new Promise((resolve) => setTimeout(resolve, 400));
    return {
      before,
      after: list.scrollTop,
      focused: document.activeElement?.getAttribute("aria-label")?.split(",")[0],
    };
  })()`);
  expect(result.after).toBe(result.before);
  expect(result.focused).toBe("Chat row3");
}, 20_000);

test("the rows after a session that leaves move at once and cover its copy", async () => {
  await openGroups({ recent: ["alpha", "beta", "gamma"] });
  const result = await view.evaluate<{
    moved: number;
    covered: boolean;
    background: string;
  }>(`(() => {
    const row = (title) =>
      [...document.querySelectorAll("li")].find(
        (item) => !item.closest("[inert]") && item.querySelector("button")?.getAttribute("aria-label")?.startsWith(title + ","),
      );
    const from = row("Chat gamma").getBoundingClientRect().top;
    setSessionGroups({ recent: ["alpha", "gamma"] });
    // A slow computer can draw no frame in 60 ms, so the test sets the time of the motion.
    for (const animation of document.getAnimations()) {
      animation.pause();
      animation.currentTime = 60;
    }
    const gamma = row("Chat gamma").getBoundingClientRect();
    const background = getComputedStyle(row("Chat gamma")).backgroundColor;
    const copyItem = document.querySelector("li[inert]");
    const copy = copyItem.getBoundingClientRect();
    // Hit testing follows the paint order once the copy takes the pointer. The point where the
    // moving row and the copy overlap shows the moving row.
    for (const element of [copyItem, copyItem.parentElement]) element.style.pointerEvents = "auto";
    copyItem.inert = false;
    const y = Math.max(gamma.top, copy.top) + 1;
    const hit = document.elementFromPoint(gamma.left + gamma.width / 2, y);
    const moved = from - gamma.top;
    return { moved, covered: hit?.closest("li") === row("Chat gamma"), background };
  })()`);
  expect(result.moved).toBeGreaterThan(5);
  expect(result.covered).toBe(true);
  // The moving row paints the sidebar color over the copy.
  expect(result.background).toBe("rgb(1, 2, 3)");
}, 20_000);

test("the copy of a session that leaves shows no list marker", async () => {
  await openGroups({ recent: ["alpha", "beta", "gamma"] });
  const marker = await view.evaluate(`(async () => {
    setSessionGroups({ recent: ["alpha", "gamma"] });
    await new Promise((resolve) => setTimeout(resolve, 30));
    return getComputedStyle(document.querySelector("li[inert]")).listStyleType;
  })()`);
  expect(marker).toBe("none");
}, 20_000);

test.each([
  ["rows move", ""],
  // The second change ends each running move and starts it again to another place.
  ["rows move again during their move", "setSessionGroups({ running: ['last'], recent: rows });"],
  ["rows come back while their copies fade out", "setSessionGroups({ recent: ['last'] });"],
])(
  "the number of forced layouts does not grow with the list when %s",
  async (_case, prepare) => {
    const forcedLayouts = async (size: number): Promise<{ forced: number; animated: number }> => {
      const rows = Array.from({ length: size }, (_, index) => `row${index}`);
      const url = new URL(app.url);
      url.searchParams.set("groups", JSON.stringify({ recent: [...rows, "last"] }));
      await view.navigate(url.href);
      await view.scrollTo('section[aria-label="Needs you"]', { timeout: 3_000 });
      return view.evaluate(`(() => {
      const rows = ${JSON.stringify(rows)};
      ${prepare}
      const forced = countForcedLayouts(() => setSessionGroups({ running: ["last", "new"], recent: rows }));
      const animated = new Set(document.getAnimations().map(({ effect }) => effect.target)).size;
      return { forced, animated };
    })()`);
    };
    const short = await forcedLayouts(4);
    const long = await forcedLayouts(24);
    // Each row of the list moves or shows again.
    expect(short.animated).toBeGreaterThanOrEqual(4);
    expect(long.animated).toBeGreaterThanOrEqual(24);
    expect(long.forced).toBe(short.forced);
  },
  20_000,
);
