import { describe, expect, test } from "bun:test";
import { deriveToolPreview } from "./tool-preview";

describe("deriveToolPreview", () => {
  test("uses generic input when a specialized preview has no matching field", () => {
    const cases = [
      {
        tool: "bash",
        rawInput: { description: "shell fallback" },
        expectedPreview: "shell fallback",
      },
      {
        tool: "question",
        rawInput: { name: "question fallback" },
        expectedPreview: "question fallback",
      },
      {
        tool: "odt_set_spec",
        rawInput: { description: "workflow fallback" },
        expectedPreview: "workflow fallback",
      },
      {
        tool: "webfetch",
        rawInput: { description: "web fallback" },
        expectedPreview: "web fallback",
      },
      {
        tool: "session_read",
        rawInput: { description: "session fallback" },
        expectedPreview: "session fallback",
      },
    ] as const;

    for (const testCase of cases) {
      expect(
        deriveToolPreview({
          tool: testCase.tool,
          rawInput: testCase.rawInput,
        }),
      ).toBe(testCase.expectedPreview);
    }
  });

  test("cuts a long command earlier than another long preview", () => {
    const long = "a".repeat(140);

    expect(deriveToolPreview({ tool: "bash", rawInput: { command: long } })).toBe(
      `${"a".repeat(120)}...`,
    );
    expect(deriveToolPreview({ tool: "grep", rawInput: { pattern: long } })).toBe(long);
  });

  test("derives previews for namespaced ODT tool ids", () => {
    expect(
      deriveToolPreview({
        tool: "functions.openducktor_odt_set_plan",
        rawInput: { taskId: "task-42" },
      }),
    ).toBe("task-42");
  });

  test("handles singular lsp_diagnostic tool ids like other lsp tools", () => {
    expect(
      deriveToolPreview({
        tool: "lsp_diagnostic",
        rawInput: {
          symbol: "AuthContext",
          path: "/repo/apps/web/src/contexts/AuthContext.tsx",
        },
      }),
    ).toBe("AuthContext");
  });

  test("does not treat substring matches as question tools", () => {
    expect(
      deriveToolPreview({
        tool: "question_parser",
        rawInput: {
          name: "parse-questions",
          questions: [{ question: "Which runtime should we use?" }],
        },
      }),
    ).toBe("parse-questions");
  });

  test("derives skill previews from slash and backslash separated paths", () => {
    expect(
      deriveToolPreview({
        tool: "skill",
        rawInput: {
          path: "C:\\Users\\max\\.codex\\skills\\review-code.md",
        },
      }),
    ).toBe("review-code");
  });
});
