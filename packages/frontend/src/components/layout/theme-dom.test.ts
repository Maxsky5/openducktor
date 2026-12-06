import { afterEach, describe, expect, test } from "bun:test";
import { applyThemeToDocument, readDocumentTheme } from "./theme-dom";

describe("theme-dom", () => {
  afterEach(() => {
    document.documentElement.classList.remove("light", "dark", "midnight");
  });

  test("gives Midnight the dark class, so the dark styles apply, and reads it back", () => {
    applyThemeToDocument("midnight");
    expect([...document.documentElement.classList]).toEqual(["dark", "midnight"]);
    expect(readDocumentTheme("light")).toBe("midnight");

    applyThemeToDocument("light");
    expect([...document.documentElement.classList]).toEqual(["light"]);
    expect(readDocumentTheme("dark")).toBe("light");
  });
});
