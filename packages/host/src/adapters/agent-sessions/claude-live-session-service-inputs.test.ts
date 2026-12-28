import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { requireClaudePolicy } from "./claude-live-session-service-inputs";

describe("Claude live-session service inputs", () => {
  test("rejects control inputs routed to a different runtime", async () => {
    await expect(Effect.runPromise(requireClaudePolicy("codex", "start-session"))).rejects.toThrow(
      "requires a Claude runtime",
    );
  });
});
