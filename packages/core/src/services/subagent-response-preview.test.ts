import { expect, test } from "bun:test";
import {
  subagentResponsePreview,
  SUBAGENT_RESPONSE_PREVIEW_LENGTH,
} from "./subagent-response-preview";

test("keeps a bounded single line without splitting an emoji", () => {
  expect(subagentResponsePreview("   \n ")).toBeUndefined();
  expect(subagentResponsePreview("  First line\n\n second line ")).toBe("First line second line");
  const prefix = "A".repeat(SUBAGENT_RESPONSE_PREVIEW_LENGTH - 2);
  expect(subagentResponsePreview(prefix + "🌕 next")).toBe(prefix + "🌕…");
});
