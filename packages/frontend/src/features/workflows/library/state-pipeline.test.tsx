import { afterEach, describe, expect, test } from "bun:test";
import type { WorkflowLibraryState } from "@openducktor/contracts";
import { render, screen } from "@testing-library/react";
import { StatePipeline } from "./state-pipeline";

const states = (...labels: string[]): WorkflowLibraryState[] =>
  labels.map((label) => ({ id: label.toLowerCase(), label }));

/** The page has no layout here, so each list item is 30px wide and the strip is `width` wide. */
const stubStripWidth = (width: number): (() => void) => {
  const prototype = HTMLElement.prototype;
  const client = Object.getOwnPropertyDescriptor(prototype, "clientWidth");
  const scroll = Object.getOwnPropertyDescriptor(prototype, "scrollWidth");
  Object.defineProperty(prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.tagName === "OL" ? width : 0;
    },
  });
  Object.defineProperty(prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.tagName === "OL" ? this.children.length * 30 : 0;
    },
  });
  return () => {
    if (client) Object.defineProperty(prototype, "clientWidth", client);
    if (scroll) Object.defineProperty(prototype, "scrollWidth", scroll);
  };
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
    // Three columns and the count need 7 items with their chevrons: 210px.
    restore = stubStripWidth(250);
    render(<StatePipeline states={board} />);
    expect(shownLabels().filter(Boolean)).toEqual(["Backlog", "Spec", "+4", "Done"]);
  });

  test("keeps the first and the last column of a very narrow strip", () => {
    restore = stubStripWidth(100);
    render(<StatePipeline states={states("Backlog", "Triage", "Fixing", "Done")} />);
    expect(shownLabels().filter(Boolean)).toEqual(["Backlog", "+2", "Done"]);
  });
});
