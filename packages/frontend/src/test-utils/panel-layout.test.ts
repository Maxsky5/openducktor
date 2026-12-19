import { describe, expect, test } from "bun:test";
import { panelFlexPercent } from "@/test-utils/panel-layout";

const createPanelGroup = (grows: readonly string[]): HTMLElement[] => {
  const group = document.createElement("div");
  group.setAttribute("data-group", "");
  return grows.map((grow) => {
    const panel = document.createElement("div");
    panel.setAttribute("data-panel", "");
    panel.style.flexGrow = grow;
    group.append(panel);
    return panel;
  });
};

describe("panelFlexPercent", () => {
  test("computes rounded percentages, including a valid collapsed zero share", () => {
    const [main, collapsed] = createPanelGroup(["1.001", "0"]);
    expect(panelFlexPercent(main ?? null)).toBe(100);
    expect(panelFlexPercent(collapsed ?? null)).toBe(0);

    const [top, bottom] = createPanelGroup(["0.72072", "0.28028"]);
    expect(panelFlexPercent(top ?? null)).toBe(72);
    expect(panelFlexPercent(bottom ?? null)).toBe(28);
  });

  test("throws instead of returning zero for missing elements or invalid flexGrow values", () => {
    expect(() => panelFlexPercent(null)).toThrow();

    const detached = document.createElement("div");
    detached.setAttribute("data-panel", "");
    detached.style.flexGrow = "1";
    expect(() => panelFlexPercent(detached)).toThrow();

    const [empty] = createPanelGroup(["", "1"]);
    expect(() => panelFlexPercent(empty ?? null)).toThrow();

    const [nonNumeric] = createPanelGroup(["auto", "1"]);
    expect(() => panelFlexPercent(nonNumeric ?? null)).toThrow();

    const [zeroOnly] = createPanelGroup(["0", "0"]);
    expect(() => panelFlexPercent(zeroOnly ?? null)).toThrow();
  });
});
