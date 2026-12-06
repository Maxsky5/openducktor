import { describe, expect, test } from "bun:test";
import type { JsonValue } from "@openducktor/contracts";
import { rebaseSharedDraft } from "./shared-draft-merge";

const json = (value: JsonValue) => JSON.stringify(value);

describe("rebaseSharedDraft", () => {
  test("applies the draft edits to the latest file when the fields differ", () => {
    const base = json({ version: 1, branchPrefix: "team", agentDefaults: { a: 1, b: 1 } });
    const draft = json({ version: 1, branchPrefix: "mine", agentDefaults: { a: 2, b: 1 } });
    const latest = json({
      version: 1,
      branchPrefix: "team",
      agentDefaults: { a: 1 },
      worktreeCopyPaths: [".env"],
    });
    const rebase = rebaseSharedDraft(base, draft, latest);
    expect(rebase.kind).toBe("merged");
    if (rebase.kind !== "merged") return;
    expect(JSON.parse(rebase.text)).toEqual({
      version: 1,
      branchPrefix: "mine",
      agentDefaults: { a: 2 },
      worktreeCopyPaths: [".env"],
    });
  });

  test("names each field that both sides changed", () => {
    const base = json({ version: 1, branchPrefix: "team", worktreeCopyPaths: [".env"] });
    const draft = json({ version: 1, branchPrefix: "mine", worktreeCopyPaths: [".env", "a"] });
    const latest = json({ version: 1, branchPrefix: "theirs", worktreeCopyPaths: [".env", "b"] });
    expect(rebaseSharedDraft(base, draft, latest)).toEqual({
      kind: "conflict",
      fields: ["branchPrefix", "worktreeCopyPaths"],
    });
  });

  test("a field that one side removed and the other side changed is a conflict", () => {
    const rebase = rebaseSharedDraft(
      json({ version: 1, branchPrefix: "team" }),
      json({ version: 1 }),
      json({ version: 1, branchPrefix: "theirs" }),
    );
    expect(rebase).toEqual({ kind: "conflict", fields: ["branchPrefix"] });
  });

  test("text that is not JSON makes the whole file one conflict", () => {
    const rebase = rebaseSharedDraft(json({ version: 1 }), "{ broken", json({ version: 1 }));
    expect(rebase).toEqual({ kind: "conflict", fields: ["the whole file"] });
  });
});
