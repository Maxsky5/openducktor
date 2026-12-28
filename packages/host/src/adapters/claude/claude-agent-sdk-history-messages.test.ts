import { describe, expect, test } from "bun:test";
import { AgentRuntimeQueryError } from "@openducktor/core";
import { isClaudeSessionMissingError } from "./claude-agent-sdk-history-messages";

describe("Claude SDK history reader", () => {
  test("matches only the known missing-session history error", () => {
    expect(
      isClaudeSessionMissingError(
        new AgentRuntimeQueryError(
          "request_failed",
          "The selected Claude session is unavailable. Check its history on the host.",
        ),
      ),
    ).toBe(true);
    expect(
      isClaudeSessionMissingError(
        new AgentRuntimeQueryError("request_failed", "Claude history import failed."),
      ),
    ).toBe(false);
    expect(isClaudeSessionMissingError(new Error("request_failed"))).toBe(false);
  });
});
