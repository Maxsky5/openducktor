import { describe, expect, test } from "bun:test";
import { formatDateTime } from "./date-time";

describe("formatDateTime", () => {
  test("formats a time as a local date and time", () => {
    const value = "2026-09-02T10:00:00Z";
    const expected = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(value));
    expect(formatDateTime(value)).toBe(expected);
  });

  test("keeps a value that is not a date", () => {
    expect(formatDateTime("unknown")).toBe("unknown");
  });
});
