import { describe, expect, test } from "bun:test";
import { taskMetadataPayloadSchema } from "./index";

describe("workflow artifact metadata contracts", () => {
  test("task metadata artifacts accept optional decode errors", () => {
    const parsed = taskMetadataPayloadSchema.parse({
      artifacts: {
        spec: {
          markdown: "",
          updatedAt: "2026-02-20T09:00:00Z",
          error: "Failed to decode openducktor.documents.spec[0]: invalid base64 payload",
        },
        plan: { markdown: "# Plan", updatedAt: null },
        qaReport: {
          markdown: "",
          verdict: "rejected",
          updatedAt: null,
          revision: null,
          error: "Failed to decode openducktor.documents.qaReports[0]: invalid gzip payload",
        },
      },
      targetBranch: {
        remote: "origin",
        branch: "release/2026.04",
      },
      agentSessions: [],
    });

    expect(parsed.artifacts.spec?.error).toContain("invalid base64 payload");
    expect(parsed.targetBranch).toEqual({ remote: "origin", branch: "release/2026.04" });
    expect(parsed.artifacts.qaReport?.verdict).toBe("rejected");
    expect(parsed.artifacts.qaReport?.error).toContain("invalid gzip payload");
  });
});
