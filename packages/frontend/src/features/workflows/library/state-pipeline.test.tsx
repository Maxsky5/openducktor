import { afterEach, describe, expect, test } from "bun:test";
import type { WorkflowLibraryState } from "@openducktor/contracts";
import { render, screen } from "@testing-library/react";
import { StatePipeline } from "./state-pipeline";

const states = (...labels: string[]): WorkflowLibraryState[] =>
  labels.map((label) => ({ id: label.toLowerCase(), label }));

/**
 * The page has no layout here. The strip is `width` wide, and each list item takes 8px a
 * character and 12px more, so a chevron takes 12px.
 */
const stubStripWidth = (width: number): (() => void) => {
  const prototype = HTMLElement.prototype;
  const stubbed = ["clientWidth", "scrollWidth"] as const;
  // The sizes come from `Element.prototype`, so the stubs go on `HTMLElement.prototype` and go
  // again after the test.
  const own = stubbed.map((name) => Object.getOwnPropertyDescriptor(prototype, name));
  Object.defineProperty(prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.tagName === "OL" ? width : 0;
    },
  });
  Object.defineProperty(prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.tagName !== "OL") return 0;
      return [...this.children].reduce(
        (sum, item) => sum + (item.textContent ?? "").length * 8 + 12,
        0,
      );
    },
  });
  return () =>
    stubbed.forEach((name, index) => {
      const descriptor = own[index];
      if (descriptor) Object.defineProperty(prototype, name, descriptor);
      else Reflect.deleteProperty(prototype, name);
    });
};

let restore = (): void => {};
afterEach(() => restore());

const shownLabels = (): string[] =>
  screen.getAllByRole("listitem").map((item) => item.textContent ?? "");

describe("StatePipeline", () => {
  const board = states("Backlog", "Spec", "Plan", "Build", "QA", "Review", "Done");

  test("names two middle columns of a long board when they fit", () => {
    restore = stubStripWidth(1000);
    render(<StatePipeline states={board} />);
    expect(shownLabels().filter(Boolean)).toEqual(["Backlog", "Spec", "Plan", "+3", "Done"]);
  });

  test("drops middle columns into the count until the strip fits on one line", () => {
    // Two middle columns need 276px, one needs 220px.
    restore = stubStripWidth(250);
    render(<StatePipeline states={board} />);
    expect(shownLabels().filter(Boolean)).toEqual(["Backlog", "Spec", "+4", "Done"]);
  });

  test("keeps the first and the last column of a very narrow strip, and lets them shorten", () => {
    restore = stubStripWidth(100);
    render(<StatePipeline states={states("Backlog", "Triage", "Fixing", "Done")} />);
    expect(shownLabels().filter(Boolean)).toEqual(["Backlog", "+2", "Done"]);
    const items = screen.getAllByRole("listitem").filter((item) => item.textContent);
    expect(items[0]!.className).toContain("min-w-0");
    expect(items.at(-1)!.className).toContain("min-w-0");
  });

  test("names the middle columns again when shorter columns of the same count come", () => {
    restore = stubStripWidth(300);
    const long = states(
      "Backlog",
      "Specification review",
      "Planning stage",
      "Build",
      "QA",
      "Review",
      "Done",
    );
    const view = render(<StatePipeline states={long} />);
    expect(shownLabels().filter(Boolean)).toEqual(["Backlog", "+5", "Done"]);

    view.rerender(<StatePipeline states={board} />);

    expect(shownLabels().filter(Boolean)).toEqual(["Backlog", "Spec", "Plan", "+3", "Done"]);
  });
});
