import { describe, expect, test } from "bun:test";
import type { AgentUserMessageDisplayPart } from "@openducktor/core";
import { withoutTextRange } from "./message-text-range";

const skill = (start: number, end: number): AgentUserMessageDisplayPart => ({
  kind: "skill_mention",
  skill: { id: "s1", name: "review", path: "/skills/review" },
  sourceText: { value: "$review", start, end },
});

describe("withoutTextRange", () => {
  test("cuts the range across text parts and keeps synthetic text", () => {
    const parts: AgentUserMessageDisplayPart[] = [
      { kind: "text", text: "Hello " },
      { kind: "text", text: "context", synthetic: true },
      { kind: "text", text: "big world" },
      { kind: "text", text: "!" },
    ];
    expect(withoutTextRange(parts, 3, 10)).toEqual([
      { kind: "text", text: "Hel" },
      { kind: "text", text: "context", synthetic: true },
      { kind: "text", text: "world" },
      { kind: "text", text: "!" },
    ]);
    expect(withoutTextRange(parts, 6, 16)).toEqual([
      { kind: "text", text: "Hello " },
      { kind: "text", text: "context", synthetic: true },
    ]);
  });

  test("drops references in the range and moves later references back", () => {
    const parts = [
      { kind: "text" as const, text: "0123456789" },
      skill(0, 2),
      skill(3, 5),
      skill(6, 8),
    ];
    expect(withoutTextRange(parts, 2, 6)).toEqual([
      { kind: "text", text: "016789" },
      skill(0, 2),
      skill(2, 4),
    ]);
  });
});
