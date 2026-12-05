import { describe, expect, test } from "bun:test";
import { openCodeAgentDialect, openCodeMcpDialect } from "./opencode-table-dialects";

describe("OpenCode table dialects", () => {
  test("a V2 server takes only the object form of its timeout", () => {
    const entry = { type: "local", command: ["docs-mcp"] };
    expect(openCodeMcpDialect.entrySchema?.safeParse({ ...entry, timeout: 5000 }).success).toBe(
      false,
    );
    expect(
      openCodeMcpDialect.entrySchema?.safeParse({ ...entry, timeout: { startup: 5000 } }).success,
    ).toBe(true);
  });

  test("an agent of the config table keeps its instructions in system, never in prompt", () => {
    const read = openCodeAgentDialect.read(
      { description: "Reviews", prompt: "Ignored by OpenCode." },
      { format: "json", text: "", options: {} },
    );
    expect(read.content).toMatchObject({ kind: "subagent", instructions: "" });
    const written = openCodeAgentDialect.write(
      { kind: "subagent", name: "reviewer", description: "Reviews", instructions: "Review." },
      { prompt: "Ignored by OpenCode." },
      { model: null, effort: null },
    );
    expect(written).toMatchObject({ system: "Review." });
    expect(written).not.toHaveProperty("prompt");
  });
});
