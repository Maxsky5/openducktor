import {
  advance,
  expect,
  playOnFakeClock,
  runUntil,
  scrollIntoPlayZone,
  shownText,
  test,
} from "./fixtures";

/** The scenes of each tab list, in the order of its tabs. */
const sceneTabs = [
  ["teamwork", ["delegate", "side-chat", "handoff"]],
  ["sessions", ["chat", "html-preview", "agent-browser", "annotate", "goal-mode"]],
] as const;

/** The interactive page holds a frame from the middle of its scene, which ends in full screen. */
const MIDDLE_FRAME = "html-preview";

for (const [name, tabs] of sceneTabs) {
  test(
    `the ${name} tabs play one scene after the other at one height, and a click selects a scene`,
    { tag: "@loop" },
    async ({ page }, testInfo) => {
      test.skip(!testInfo.project.name.endsWith("-light"), "One theme plays the long scenes.");
      test.setTimeout(300_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const root = page.locator(`[data-scene-tabs="${name}"]`);
      // With reduced motion, a tab shows the static frame of its scene.
      const still = new Map<string, string>();
      for (const scene of tabs) {
        await root.locator(`[data-chapter="${scene}"]`).click();
        still.set(scene, await shownText(page, `[data-chapter-panel="${scene}"] [data-stage]`));
      }
      await playOnFakeClock(page);
      await scrollIntoPlayZone(root);
      const heights = new Set<number>();
      for (const [index, scene] of tabs.entries()) {
        const tab = root.locator(`[data-chapter="${scene}"]`);
        const panel = root.locator(`[data-chapter-panel="${scene}"]`);
        await expect(tab, scene).toHaveAttribute("aria-selected", "true");
        await expect(panel, scene).toBeVisible();
        await expect(root.locator("[data-chapter-panel]:visible")).toHaveCount(1);
        // A part of a closed panel would show over the open one, because the panels share a cell.
        const leaks = await root
          .locator("[data-chapter-panel][hidden] *")
          .evaluateAll(
            (parts) =>
              parts.filter((part) => getComputedStyle(part).visibility === "visible").length,
          );
        expect(leaks, scene).toBe(0);
        heights.add(await root.evaluate((list) => list.getBoundingClientRect().height));
        const next = root.locator(`[data-chapter="${tabs[(index + 1) % tabs.length]}"]`);
        await runUntil(page, async () => (await next.getAttribute("aria-selected")) === "true", 70);
        // The cover holds the last frame of the scene while the next scene fades in. A phone shows
        // one part of a session at a time, so its last frame can show another part.
        if (scene !== MIDDLE_FRAME && testInfo.project.name === "desktop-light")
          expect(
            await shownText(page, `[data-scene-tabs="${name}"] [data-stage-cover]`),
            `the last frame of ${scene}`,
          ).toBe(still.get(scene));
      }
      // The page does not move when the next tab opens.
      expect([...heights]).toHaveLength(1);
      const last = root.locator(`[data-chapter="${tabs.at(-1)}"]`);
      await last.click();
      await expect(last).toHaveAttribute("aria-selected", "true");
      expect(errors).toEqual([]);
    },
  );
}

test(
  "a scene plays again while the keyboard focus is on its tab",
  { tag: "@story" },
  async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-light", "One project plays the long scenes.");
    await playOnFakeClock(page);
    const root = page.locator('[data-scene-tabs="teamwork"]');
    await scrollIntoPlayZone(root);
    const tab = root.locator('[data-chapter="delegate"]');
    await tab.focus();
    await page.keyboard.press("Home");
    const progress = (): Promise<number> =>
      tab.evaluate((element) => Number(element.style.getPropertyValue("--progress")));
    await runUntil(page, async () => (await progress()) > 0.9, 40);
    await runUntil(page, async () => (await progress()) < 0.5, 10);
    expect(await progress()).toBeLessThan(0.5);
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(tab).toBeFocused();
  },
);

test("while motion is paused, a tab shows the static frame of its scene", async ({ page }) => {
  const stage = '[data-chapter-panel="goal-mode"] [data-stage]';
  const goal = page.locator('[data-chapter="goal-mode"]');
  await goal.click();
  const still = await shownText(page, stage);
  await playOnFakeClock(page);
  await page.getByRole("button", { name: "Pause animations" }).click();
  await goal.click();
  await advance(page, 1000);
  expect(await shownText(page, stage)).toBe(still);
  // The scene plays from its start when the motion resumes.
  await page.getByRole("button", { name: "Play animations" }).click();
  await scrollIntoPlayZone(page.locator('[data-scene-tabs="sessions"]'));
  await advance(page, 1000);
  expect(await shownText(page, stage)).not.toBe(still);
});
