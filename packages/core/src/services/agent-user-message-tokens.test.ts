import { describe, expect, test } from "bun:test";
import type { AgentUserMessagePart } from "../types/agent-orchestrator";
import { serializeAgentUserMessagePartsToText } from "./agent-user-message-parts";
import {
  type AgentMessageTextToken,
  agentMessagePartsFromText,
  findAgentMessageTextTokens,
} from "./agent-user-message-tokens";

const values = (text: string) =>
  findAgentMessageTextTokens(text).map((token) => {
    if (token.kind === "slash_command") return `/${token.trigger}`;
    if (token.kind === "skill_mention") return `$${token.name}`;
    return `@${token.path}`;
  });

const knownParts = (token: AgentMessageTextToken): AgentUserMessagePart | null => {
  if (token.kind === "slash_command")
    return {
      kind: "slash_command",
      command: { id: token.trigger, trigger: token.trigger, title: token.trigger, hints: [] },
    };
  if (token.kind === "skill_mention")
    return token.name === "review"
      ? {
          kind: "skill_mention",
          skill: { id: "review", name: "review", path: "/skills/review/SKILL.md" },
        }
      : null;
  return {
    kind: "file_reference",
    file: { id: token.path, path: token.path, name: token.path, kind: "default" },
  };
};

describe("findAgentMessageTextTokens", () => {
  test("reads a leading command, skills, and files in text order", () => {
    expect(values('/goal Ship $review on @docs/plan.md and @"my notes/a b.md".')).toEqual([
      "/goal",
      "$review",
      "@docs/plan.md",
      "@my notes/a b.md",
    ]);
  });

  test("reads a command only at the start of the text", () => {
    expect(values("Run /goal later, see /usr/bin")).toEqual([]);
    expect(values("  /compact")).toEqual(["/compact"]);
    expect(values("    /compact")).toEqual(["/compact"]);
    expect(values("\t/compact")).toEqual(["/compact"]);
    expect(values("/usr/bin/env")).toEqual([]);
  });

  test("leaves amounts, emails, and tokens in code as text while keeping indented prose tokens", () => {
    expect(values("It costs $5, mail me@example.com, run `$review @a.md`.")).toEqual([]);
    expect(values("```\n@src/a.ts $review\n```\nthen @src/b.ts")).toEqual(["@src/b.ts"]);
    expect(values("Please review:\n\n    @src/app.ts and $review")).toEqual([
      "@src/app.ts",
      "$review",
    ]);
  });

  test("removes trailing punctuation from a bare token", () => {
    expect(values("Read @README.md, then use $review.")).toEqual(["@README.md", "$review"]);
  });
});

describe("agentMessagePartsFromText", () => {
  test("turns known tokens into parts and keeps the others as text", () => {
    const text = "/goal Use $review and $unknown on @src/a.ts now";
    const parts = agentMessagePartsFromText(text, findAgentMessageTextTokens(text), knownParts);
    expect(parts.map((part) => part.kind)).toEqual([
      "slash_command",
      "text",
      "skill_mention",
      "text",
      "file_reference",
      "text",
    ]);
    expect(parts[3]).toEqual({ kind: "text", text: " and $unknown on " });
  });

  test("reads back the text that the parts write", () => {
    const text = "/goal Use $review on @src/a.ts now";
    const parts = agentMessagePartsFromText(text, findAgentMessageTextTokens(text), knownParts);
    expect(serializeAgentUserMessagePartsToText(parts)).toBe(text);
  });
});
