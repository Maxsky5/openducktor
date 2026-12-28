import {
  expect,
  playOnFakeClock,
  reload,
  runUntil,
  scrollIntoPlayZone,
  shownText,
  steps,
  test,
} from "./fixtures";

test("the workflow steps are tabs with arrows, Home, End, and one tab stop", async ({ page }) => {
  const tablist = page.getByRole("tablist", { name: "Workflow steps" });
  const tabs = tablist.getByRole("tab");
  await expect(tabs).toHaveCount(steps.length);
  // A tab has a short name. Its text goes to the description.
  await expect(tabs.first()).toHaveAccessibleName("01 Spec");
  await expect(tabs.first()).toHaveAccessibleDescription(/^The Spec agent reads the task/);
  const panels = page.locator('#workflow [role="tabpanel"]');
  await tabs.first().focus();
  await page.keyboard.press("ArrowLeft");
  await expect(tabs.last()).toBeFocused();
  await expect(tabs.last()).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#workflow-panel-review")).toBeVisible();
  await expect(panels.filter({ visible: true })).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await expect(tabs.first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(tabs.last()).toBeFocused();
  await page.keyboard.press("Home");
  await expect(tabs.first()).toBeFocused();
  await expect(tablist.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
  for (const [index, id] of steps.entries()) {
    await tabs.nth(index).click();
    await expect(page.locator(`#workflow-panel-${id}`)).toBeVisible();
    await expect(page.locator(`#workflow-panel-${id} [data-stage]`)).toHaveAttribute(
      "aria-label",
      /^The session page of a task\./,
    );
    await expect(panels.filter({ visible: true })).toHaveCount(1);
  }
});

test("on a phone, a longer workflow text moves the start line of the view below", async ({
  page,
}, testInfo) => {
  // The Build text takes one more line only at the phone width.
  test.skip(testInfo.project.name !== "phone-light", "The test needs the phone width.");
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("The phone project needs a viewport size.");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await reload(page);
  const chapters = page.locator('[data-chapters="workflow"]');
  const before = await chapters.evaluate((element) => element.getBoundingClientRect().height);
  await page.getByRole("tab", { name: "03 Build" }).click();
  // At this width, the Build text takes one more line than the Spec text.
  await expect
    .poll(() => chapters.evaluate((element) => element.getBoundingClientRect().height))
    .toBeGreaterThan(before + 10);
  // The Runtimes view moves only while its top is above 88% of the screen.
  const runtimes = page.locator('[data-scene="runtimes"]');
  const line = viewport.height * 0.88;
  const placeTop = (top: number) =>
    runtimes.evaluate((element, y) => {
      window.scrollTo(0, window.scrollY + element.getBoundingClientRect().top - y);
    }, top);
  await placeTop(line - 10);
  await expect(runtimes).toHaveAttribute("data-motion", "running");
  await placeTop(line + 10);
  await expect(runtimes).toHaveAttribute("data-motion", "paused");
});

test(
  "each workflow step ends on its static frame, and the next step starts there",
  { tag: "@story" },
  async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-light", "One project plays the long scenes.");
    // The fake clock plays the five steps and the return to the first step.
    test.setTimeout(420_000);
    // With reduced motion, a tab shows the static frame of its step.
    const still = new Map<string, string>();
    for (const [index, id] of steps.entries()) {
      await page.getByRole("tab").nth(index).click();
      still.set(id, await shownText(page, `#workflow-panel-${id} [data-stage]`));
    }
    await playOnFakeClock(page);
    const chapters = page.locator('[data-chapters="workflow"]');
    const cover = chapters.locator("[data-stage-cover]");
    const stage = chapters.locator("[data-chapter-panel]:not([hidden]) [data-stage]");
    await scrollIntoPlayZone(chapters);
    for (const [index, id] of steps.entries()) {
      const next = steps[(index + 1) % steps.length];
      await runUntil(page, async () => (await cover.count()) > 0, 90);
      await expect(chapters.getByRole("tab", { selected: true })).toHaveAttribute(
        "data-chapter",
        next ?? "",
      );
      // The cover holds the last frame of the step before. The stage holds the first frame.
      expect(
        await shownText(page, '[data-chapters="workflow"] [data-stage-cover]'),
        `the last frame of ${id}`,
      ).toBe(still.get(id));
      const [last, first] = await chapters.evaluate((root) =>
        ["[data-stage-cover]", "[data-chapter-panel]:not([hidden]) [data-stage]"].map(
          (selector) => {
            const frame = root.querySelector(selector);
            if (!frame) throw new Error(`The chapter player has no ${selector}.`);
            const rail = [...frame.querySelectorAll(".st-step[data-step]")];
            return {
              action: frame.querySelector("[data-action]")?.textContent,
              model: frame.querySelector("[data-composer] [data-model-name]")?.textContent,
              tones: rail.map((step) => step.getAttribute("data-tone")),
              selected: rail.findIndex((step) => step.getAttribute("aria-pressed") === "true"),
            };
          },
        ),
      );
      // A renamed hook would make both models undefined and the comparison empty.
      expect(last?.model, `the model of ${next}`).toBeTruthy();
      // The last step ends the story, and the first step starts a new task. The Review step opens
      // after QA approves the fix.
      if (next !== "spec" && next !== "review") {
        expect(first, `the first frame of ${next}`).toEqual(last);
      }
      await runUntil(page, async () => (await cover.count()) === 0, 2);
      await expect(cover).toHaveCount(0);
      if (next === "qa") {
        // You start the QA review. No QA session exists yet, so only a fresh start is possible.
        const dialog = stage.locator(".st-dialog");
        await runUntil(page, async () => (await dialog.count()) > 0, 5);
        await expect(dialog).toContainText("Start QA session");
        await expect(stage.locator('[data-mode="reuse"]')).toHaveAttribute("data-disabled");
      }
    }
  },
);

test(
  "while the Spec agent waits for your answer, the sidebar and the workspace tile show it",
  { tag: "@story" },
  async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-light", "One project plays the long scenes.");
    test.setTimeout(120_000);
    await playOnFakeClock(page);
    await scrollIntoPlayZone(page.locator('[data-chapters="workflow"]'));
    const stage = page.locator("#workflow-panel-spec [data-stage]");
    const input = stage.locator('[data-rail-tile="fieldnotes"] [data-rail-badge="input"]');
    const waiting = stage.locator('[data-nav-count="needs_you"]');
    // The question moves the session to Needs you, and the tile of its workspace shows a badge.
    await runUntil(page, () => input.isVisible(), 30);
    await expect(input).toBeVisible();
    await expect(waiting).toHaveText("1");
    // The answers send the session back to work.
    await runUntil(page, async () => !(await input.isVisible()), 30);
    await expect(input).toBeHidden();
    await expect(waiting).toHaveText("0");
  },
);
