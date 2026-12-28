import { describe, expect, test } from "bun:test";
import { SLIDE_CLOSE_EASE } from "./replicas/mobile/app-motion";
import { RISE_IN } from "./replicas/mobile/arrivals";
import { FEEDBACK, HOLD } from "./replicas/mobile/finger";
import { MENU_CLOSE } from "./replicas/mobile/menus";
import { PARENT_SHIFT, SHEET_FADE, SLIDE } from "./replicas/mobile/screens";
import { readProduct } from "./test-support/product-source";

const ms = (seconds: number): number => Math.round(seconds * 1_000);

// The mobile app has its durations and its curves in native resources and in modules that import
// React Native, so the tests read the product source as text.
describe("the motion of the mobile app copied in the replicas", () => {
  test("a pushed screen, its parent, and a full sheet move as the Android resources say", async () => {
    const plugin = await readProduct("apps/mobile/plugins/with-android-stack-fades.js");
    expect(plugin).toContain(`const SLIDE_OPEN_MS = ${ms(SLIDE.open)};`);
    expect(plugin).toContain(`const SLIDE_OPEN_LEAD_MS = ${ms(SLIDE.lead)};`);
    expect(plugin).toContain(`const SLIDE_CLOSE_MS = ${ms(SLIDE.close)};`);
    expect(plugin).toContain(`const FADE_DURATION_MS = ${ms(SHEET_FADE)};`);
    expect(plugin).toContain(
      `const CLOSE_EASE = interpolator(${SLIDE_CLOSE_EASE.replaceAll(",", ", ")});`,
    );
    expect(plugin).toContain(`slideOpen("0%", "${PARENT_SHIFT}%")`);
  });

  test("a menu fades out in the time of the app on Android", async () => {
    const popover = await readProduct("apps/mobile/src/ui/anchored-popover.tsx");
    expect(popover).toContain(`Platform.OS === "android" ? ${ms(MENU_CLOSE)} : `);
  });

  test("the press feedback of a control has the times and the strength of the app", async () => {
    const button = await readProduct("apps/mobile/src/ui/android-tap-button.tsx");
    expect(button).toContain(`export const LONG_PRESS_MS = ${ms(HOLD)};`);
    expect(button).toContain(`export const PRESS_RELEASE_MS = ${ms(FEEDBACK.opacity.out)};`);
    expect(button).toContain(`feedback === "scale" ? ${ms(FEEDBACK.scale.out)} : PRESS_RELEASE_MS`);
    expect(button).toContain(
      `(1 - pressed * ${(1 - FEEDBACK.opacity.pressed.opacity).toFixed(1)})`,
    );
    expect(button).toContain(`1 - pressed * ${(1 - FEEDBACK.scale.pressed.scale).toFixed(2)} }`);
  });

  test("a row that comes live fades and rises as in the app", async () => {
    const tokens = await readProduct("apps/mobile/src/theme/tokens.ts");
    expect(tokens).toContain(
      `from: { opacity: 0, transform: [{ translateY: ${RISE_IN.rise} }] } },\n  animationDuration: ${ms(RISE_IN.duration)},`,
    );
  });
});
