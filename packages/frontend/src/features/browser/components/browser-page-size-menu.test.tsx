import { describe, expect, mock, test } from "bun:test";
import type { BrowserViewport } from "@openducktor/contracts";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { BrowserPageSizeMenu } from "./browser-page-size-menu";

const renderMenu = (viewport: BrowserViewport | null) => {
  const onChoose = mock((_viewport: BrowserViewport | null) => {});
  render(<BrowserPageSizeMenu viewport={viewport} onChoose={onChoose} />);
  return { onChoose };
};

const preset = (name: string): HTMLElement =>
  within(screen.getByRole("list", { name: "Common sizes" })).getByRole("button", {
    name: new RegExp(`^${name}`),
  });

const applyCustomSize = (width: string, height: string): void => {
  fireEvent.change(screen.getByRole("textbox", { name: "Width" }), { target: { value: width } });
  fireEvent.change(screen.getByRole("textbox", { name: "Height" }), { target: { value: height } });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
};

describe("BrowserPageSizeMenu", () => {
  test("marks the preset of the current size and chooses another preset", () => {
    const { onChoose } = renderMenu({ width: 1280, height: null });

    expect(preset("Laptop").getAttribute("aria-pressed")).toBe("true");
    expect(preset("Fit panel").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(preset("Mobile"));
    fireEvent.click(preset("Fit panel"));

    expect(onChoose.mock.calls).toEqual([[{ width: 390, height: 844 }], [null]]);
  });

  test("shows a size that no preset has in the custom form", () => {
    renderMenu({ width: 1000, height: 700 });

    expect(
      within(screen.getByRole("list", { name: "Common sizes" }))
        .getAllByRole("button")
        .some((button) => button.getAttribute("aria-pressed") === "true"),
    ).toBe(false);
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Width" }).value).toBe("1000");
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Height" }).value).toBe("700");
  });

  test("applies a custom size, and an empty height follows the panel", () => {
    const { onChoose } = renderMenu(null);

    applyCustomSize("1024", "768");
    applyCustomSize(" 1500 ", "");

    expect(onChoose.mock.calls).toEqual([
      [{ width: 1024, height: 768 }],
      [{ width: 1500, height: null }],
    ]);
  });

  test("refuses a size outside the limits and tells the user which field to fix", () => {
    const { onChoose } = renderMenu(null);

    applyCustomSize("200", "");
    expect(screen.getByRole("alert").textContent).toBe("Enter a width from 320 to 3840 px.");
    expect(screen.getByRole("textbox", { name: "Width" }).getAttribute("aria-invalid")).toBe(
      "true",
    );

    applyCustomSize("800", "12.5");
    expect(screen.getByRole("alert").textContent).toBe(
      "Enter a height from 240 to 2160 px, or leave it empty.",
    );
    expect(screen.getByRole("textbox", { name: "Height" }).getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(onChoose).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox", { name: "Height" }), { target: { value: "600" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
