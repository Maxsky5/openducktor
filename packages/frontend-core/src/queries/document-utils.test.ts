import { describe, expect, test } from "bun:test";
import type { TaskDocumentPayload } from "../types/task-documents";
import { resolveLatestDocumentPayload, toUpdatedAtTimestamp } from "./document-utils";

const payload = (overrides: Partial<TaskDocumentPayload>): TaskDocumentPayload => ({
  markdown: "",
  updatedAt: null,
  ...overrides,
});

describe("document-utils", () => {
  test("toUpdatedAtTimestamp returns null for invalid values", () => {
    expect(toUpdatedAtTimestamp(null)).toBeNull();
    expect(toUpdatedAtTimestamp("not-a-date")).toBeNull();
  });

  test("resolveLatestDocumentPayload keeps newer timestamped payload", () => {
    const current = payload({ markdown: "# Current", updatedAt: "2026-03-26T20:00:00.000Z" });
    const incoming = payload({ markdown: "# Incoming old", updatedAt: "2026-03-26T19:59:00.000Z" });

    expect(resolveLatestDocumentPayload(current, incoming)).toBe(current);
  });

  test("resolveLatestDocumentPayload accepts changed content with incoming timestamp null", () => {
    const current = payload({ markdown: "# Existing", updatedAt: "2026-03-26T20:00:00.000Z" });
    const incoming = payload({ markdown: "", updatedAt: null });

    expect(resolveLatestDocumentPayload(current, incoming)).toBe(incoming);
  });

  test("resolveLatestDocumentPayload keeps unchanged content with incoming timestamp null", () => {
    const current = payload({ markdown: "# Existing", updatedAt: "2026-03-26T20:00:00.000Z" });
    const incoming = payload({ markdown: "# Existing", updatedAt: null });

    expect(resolveLatestDocumentPayload(current, incoming)).toBe(current);
  });

  test("resolveLatestDocumentPayload accepts incoming data when current data is absent", () => {
    const incoming = payload({ markdown: "# Incoming" });

    expect(resolveLatestDocumentPayload(undefined, incoming)).toBe(incoming);
  });

  test.each(["2026-03-26T20:01:00.000Z", "2026-03-26T20:00:00.000Z"])(
    "resolveLatestDocumentPayload accepts a newer or equal timestamp %s",
    (updatedAt) => {
      const current = payload({ markdown: "# Current", updatedAt: "2026-03-26T20:00:00.000Z" });
      const incoming = payload({ markdown: "# Incoming", updatedAt });

      expect(resolveLatestDocumentPayload(current, incoming)).toBe(incoming);
    },
  );

  test("resolveLatestDocumentPayload accepts incoming data when both timestamps are null", () => {
    const current = payload({ markdown: "# Current", updatedAt: null });
    const incoming = payload({ markdown: "# Incoming", updatedAt: null });

    expect(resolveLatestDocumentPayload(current, incoming)).toBe(incoming);
  });

  test("resolveLatestDocumentPayload accepts a newer payload without an error", () => {
    const current = payload({
      markdown: "# Current",
      updatedAt: "2026-03-26T20:00:00.000Z",
      error: "Current document error",
    });
    const incoming = payload({ markdown: "# Incoming", updatedAt: "2026-03-26T20:01:00.000Z" });

    expect(resolveLatestDocumentPayload(current, incoming)).toBe(incoming);
  });
});
