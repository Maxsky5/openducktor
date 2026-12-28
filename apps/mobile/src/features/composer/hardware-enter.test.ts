import { describe, expect, test } from "bun:test";
import {
  resolveHardwareEnter,
  suggestionNavigationKeys,
  suggestionRowsForEnter,
} from "./hardware-enter";

describe("resolveHardwareEnter", () => {
  test("sends on Enter when send is open", () => {
    expect(resolveHardwareEnter({ shift: false, suggestionRows: null, sendAllowed: true })).toBe(
      "send",
    );
  });

  test("leaves Shift+Enter to the native line break", () => {
    expect(resolveHardwareEnter({ shift: true, suggestionRows: 3, sendAllowed: true })).toBe(
      "line_break",
    );
  });

  test("picks the suggestion while the suggestion list shows rows", () => {
    expect(resolveHardwareEnter({ shift: false, suggestionRows: 3, sendAllowed: true })).toBe(
      "pick_suggestion",
    );
  });

  test("does not send the typed query while the open list loads or has no row", () => {
    expect(resolveHardwareEnter({ shift: false, suggestionRows: 0, sendAllowed: true })).toBe(
      "none",
    );
  });

  test("does nothing while send is closed", () => {
    expect(resolveHardwareEnter({ shift: false, suggestionRows: null, sendAllowed: false })).toBe(
      "none",
    );
  });
});

describe("suggestionRowsForEnter", () => {
  const trigger = (kind: "pull_request" | "slash") => ({
    kind,
    textSegmentId: "t0",
    query: "",
    rangeStart: 0,
    rangeEnd: 1,
  });
  const suggestions = (count: number) => ({
    items: Array.from({ length: count }, (_, index) => ({
      kind: "pull_request" as const,
      id: `pull-request:${index}`,
      pullRequest: {
        number: index + 1,
        title: "Fix",
        url: `https://github.com/acme/app/pull/${index + 1}`,
        state: "open" as const,
      },
    })),
    isLoading: false,
    loadsLateRows: false,
    error: null,
    retry: null,
    notice: null,
    visible: true,
  });

  test("lets Enter send the # text when the pull request picker has no row", () => {
    expect(suggestionRowsForEnter(trigger("pull_request"), suggestions(0))).toBeNull();
  });

  test("lets Enter pick a pull request row", () => {
    expect(suggestionRowsForEnter(trigger("pull_request"), suggestions(2))).toBe(2);
  });

  test("keeps Enter on an empty command list", () => {
    expect(suggestionRowsForEnter(trigger("slash"), suggestions(0))).toBe(0);
  });
});

describe("suggestionNavigationKeys", () => {
  const rows = (count: number) => ({
    items: Array.from({ length: count }, (_, index) => ({
      kind: "pull_request" as const,
      id: `pull-request:${index}`,
      pullRequest: {
        number: index + 1,
        title: "Fix",
        url: `https://github.com/acme/app/pull/${index + 1}`,
        state: "open" as const,
      },
    })),
  });

  test("takes no key without a trigger", () => {
    expect(suggestionNavigationKeys(false, rows(2))).toBe("none");
  });

  test("takes only Escape while the list has no row or has not shown yet", () => {
    expect(suggestionNavigationKeys(true, rows(0))).toBe("escape");
  });

  test("takes the arrow keys and Tab while the list has rows", () => {
    expect(suggestionNavigationKeys(true, rows(2))).toBe("all");
  });
});
