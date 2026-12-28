import { describe, expect, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { type ComponentProps, useState } from "react";
import { TagSelector } from "./tag-selector";

/** Renders a selector that keeps its value, and returns its input and each change. */
const renderTagSelector = (
  initial: string[],
  props: Omit<ComponentProps<typeof TagSelector>, "value" | "onChange"> = {
    suggestions: ["frontend", "design-system"],
  },
) => {
  const changes: string[][] = [];
  function Harness() {
    const [value, setValue] = useState(initial);
    return (
      <TagSelector
        {...props}
        value={value}
        onChange={(next) => {
          changes.push(next);
          setValue(next);
        }}
      />
    );
  }
  const { container } = render(<Harness />);
  return { container, input: screen.getByRole("textbox"), changes };
};

describe("TagSelector", () => {
  test("creates a new normalized label from the input", () => {
    const { input, changes } = renderTagSelector(["backend"]);

    fireEvent.input(input, { target: { value: "Needs QA" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(changes.at(-1)).toEqual(["backend", "needs-qa"]);
  });

  test("does not create a label when tabbing out of the input", () => {
    const { input, changes } = renderTagSelector(["backend"]);

    fireEvent.input(input, { target: { value: "Needs QA" } });
    fireEvent.keyDown(input, { key: "Tab" });

    expect(changes).toEqual([]);
  });

  test("accepts a comma inside a label when Enter is the only commit key", () => {
    const { input, changes } = renderTagSelector(["ui,ux"], { commitKeys: ["Enter"] });

    fireEvent.input(input, { target: { value: "docs" } });
    fireEvent.keyDown(input, { key: "," });
    fireEvent.input(input, { target: { value: "docs,ux" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(changes).toEqual([["ui,ux", "docs,ux"]]);
  });

  test("prevents empty enter from bubbling to the parent form", () => {
    const { input } = renderTagSelector(["backend"]);

    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
  });

  test("renders selected labels with the shared chip and preserves removal behavior", () => {
    const { container } = renderTagSelector(["backend", "frontend"], { suggestions: [] });

    expect(container.querySelectorAll("svg.lucide-tag")).toHaveLength(2);

    fireEvent.click(screen.getByLabelText("Remove label backend"));

    expect(screen.queryByText("backend")).toBeNull();
    expect(screen.getByText("frontend")).toBeTruthy();
  });
});
