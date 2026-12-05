import { describe, expect, test } from "bun:test";
import type { AgentAssetNativeField } from "@openducktor/contracts";
import { agentAssetOptionKeys } from "./agent-asset-option-keys";

const field = (key: string, overrides: Partial<AgentAssetNativeField> = {}) => ({
  key,
  type: "string" as const,
  values: [],
  description: "A field.",
  example: `${key}: x`,
  deprecated: false,
  ...overrides,
});

describe("agentAssetOptionKeys", () => {
  test("a key is an option unless a form field writes it or a reader reads it as an object", () => {
    const claude = [field("model"), field("name", { setBy: "name" }), field("metadata")];
    const codex = [
      field("metadata", { type: "object" }),
      field("oauth", { type: "object", setBy: "kept" }),
    ];

    expect([...agentAssetOptionKeys([claude, codex])]).toEqual(["model"]);
    expect([...agentAssetOptionKeys([claude])]).toEqual(["model", "metadata"]);
  });
});
