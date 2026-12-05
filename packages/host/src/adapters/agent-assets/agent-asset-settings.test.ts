import { describe, expect, test } from "bun:test";
import {
  ANTIGRAVITY_MODEL,
  CLAUDE_MODEL,
  OPENCODE_MODEL,
  readSkillInvocation,
  skillInvocationFields,
  skillInvocationIssues,
} from "./agent-asset-settings";

describe("skill invocation", () => {
  test("reads each front matter way to keep a skill from the agent or from the menu", () => {
    expect(readSkillInvocation({})).toBe("agent_and_user");
    expect(readSkillInvocation({ "disable-model-invocation": true })).toBe("user_only");
    expect(readSkillInvocation({ metadata: { "opencode/autoinvoke": "no" } })).toBe("user_only");
    expect(readSkillInvocation({ "user-invocable": false })).toBe("agent_only");
    expect(readSkillInvocation({ "disable-slash-command": true })).toBe("agent_only");
  });

  test("writes only the keys of the runtimes that read the file", () => {
    expect(skillInvocationFields("user_only", ["claude"])).toEqual({
      "disable-model-invocation": true,
      "user-invocable": undefined,
      "disable-slash-command": undefined,
    });
    expect(skillInvocationFields("user_only", ["codex"])["disable-model-invocation"]).toBe(
      undefined,
    );
    expect(skillInvocationFields("agent_only", ["claude", "antigravity"])).toEqual({
      "disable-model-invocation": undefined,
      "user-invocable": false,
      "disable-slash-command": true,
    });
    expect(Object.values(skillInvocationFields("agent_and_user", ["claude"]))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  test("asks to remove OpenCode metadata that would undo the setting", () => {
    const native = { metadata: { "opencode/autoinvoke": true } };
    expect(skillInvocationIssues(native, ["opencode"])[0]?.field).toBe("nativeText");
    expect(skillInvocationIssues(native, ["claude"])).toEqual([]);
  });
});

describe("subagent model", () => {
  test("Claude reads inherit as the session model", () => {
    expect(CLAUDE_MODEL.read({ model: "inherit", effort: "high" })).toEqual({
      model: null,
      effort: "high",
    });
    expect(CLAUDE_MODEL.write({ model: "claude-opus-5-5", effort: null })).toEqual({
      model: "claude-opus-5-5",
      effort: undefined,
    });
  });

  test("OpenCode keeps the variant in the model and reads the older forms", () => {
    expect(OPENCODE_MODEL.read({ model: "anthropic/claude-sonnet-5-5#high" })).toEqual({
      model: "anthropic/claude-sonnet-5-5",
      effort: "high",
    });
    expect(OPENCODE_MODEL.read({ model: "openai/gpt-5.5", variant: "low" })).toEqual({
      model: "openai/gpt-5.5",
      effort: "low",
    });
    expect(
      OPENCODE_MODEL.read({ model: { providerID: "openai", model: "gpt-5.5", variant: "max" } }),
    ).toEqual({ model: "openai/gpt-5.5", effort: "max" });
    expect(OPENCODE_MODEL.write({ model: "openai/gpt-5.5", effort: "high" })).toEqual({
      model: "openai/gpt-5.5#high",
      variant: undefined,
    });
    expect(OPENCODE_MODEL.validate({ model: "gpt-5.5", effort: null })[0]?.field).toBe("model");
    expect(OPENCODE_MODEL.validate({ model: null, effort: "high" })[0]?.field).toBe("model");
  });

  test("Antigravity takes only its model tiers and no effort", () => {
    expect(ANTIGRAVITY_MODEL.read({ model: "inherit" })).toEqual({ model: null, effort: null });
    expect(ANTIGRAVITY_MODEL.validate({ model: "pro", effort: null })).toEqual([]);
    expect(ANTIGRAVITY_MODEL.validate({ model: "flash_lite", effort: null })).toEqual([]);
    expect(ANTIGRAVITY_MODEL.validate({ model: "gemini-3", effort: null })[0]?.field).toBe("model");
    expect(ANTIGRAVITY_MODEL.validate({ model: null, effort: "high" })[0]?.field).toBe("model");
  });
});
