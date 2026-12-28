import { afterEach, describe, expect, test } from "bun:test";
import { type Theme, themeAppearance } from "@openducktor/contracts";
import {
  readSystemAppearance,
  resolveThemePreference,
  subscribeToSystemAppearance,
} from "./theme-preference";
import { installFakeMatchMedia, restoreMatchMedia } from "@/test-utils/fake-match-media";

afterEach(restoreMatchMedia);

describe("readSystemAppearance", () => {
  test("reports the dark appearance when the operating system prefers dark", () => {
    installFakeMatchMedia(true);

    expect(readSystemAppearance()).toBe("dark");
  });

  test("reports the light appearance when the operating system prefers light", () => {
    installFakeMatchMedia(false);

    expect(readSystemAppearance()).toBe("light");
  });
});

describe("subscribeToSystemAppearance", () => {
  test("reports later operating system appearance changes until it is removed", () => {
    const query = installFakeMatchMedia(false);
    const observed: Theme[] = [];

    const unsubscribe = subscribeToSystemAppearance((appearance) => observed.push(appearance));
    query.emit(true);
    query.emit(false);
    unsubscribe();
    query.emit(true);

    expect(observed).toEqual(["dark", "light"]);
    expect(query.listeners.size).toBe(0);
  });
});

describe("resolveThemePreference", () => {
  test("follows the system appearance for the system preference", () => {
    expect(resolveThemePreference("system", "dark")).toBe("dark");
    expect(resolveThemePreference("system", "light")).toBe("light");
  });

  test("keeps an explicit preference regardless of the system appearance", () => {
    expect(resolveThemePreference("light", "dark")).toBe("light");
    expect(resolveThemePreference("dark", "light")).toBe("dark");
    expect(resolveThemePreference("midnight", "light")).toBe("midnight");
  });

  test("gives Midnight the dark appearance", () => {
    expect(themeAppearance("midnight")).toBe("dark");
    expect(themeAppearance("light")).toBe("light");
  });
});
