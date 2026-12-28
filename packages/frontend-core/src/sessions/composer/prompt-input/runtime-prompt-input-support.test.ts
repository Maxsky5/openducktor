import { describe, expect, test } from "bun:test";
import { CODEX_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import { resolveRuntimePromptInputSupport } from "./runtime-prompt-input-support";

describe("runtime-prompt-input-support", () => {
  test("derives Codex file search and skill reference capabilities", () => {
    expect(
      resolveRuntimePromptInputSupport({
        runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
        runtimeKind: "codex",
      }),
    ).toEqual({
      supportsAttachments: true,
      runtimeSupportsSlashCommands: true,
      supportsFileSearch: true,
      supportsSkillReferences: true,
      supportsSubagentReferences: false,
    });
  });

  test.each([null, "codex"] as const)(
    "returns false without a descriptor for %s",
    (runtimeKind) => {
      expect(
        resolveRuntimePromptInputSupport({
          runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
          runtimeKind,
        }),
      ).toEqual({
        supportsAttachments: false,
        runtimeSupportsSlashCommands: false,
        supportsFileSearch: false,
        supportsSkillReferences: false,
        supportsSubagentReferences: false,
      });
    },
  );
});
