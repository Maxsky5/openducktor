import { describe, expect, test } from "bun:test";
import type { AgentAssetNativeField } from "@openducktor/contracts";
import {
  listFromText,
  listText,
  optionDefault,
  optionLabel,
  optionSections,
  type OptionField,
  runtimeFields,
} from "./native-option-fields";

const field = (overrides: Partial<AgentAssetNativeField>): AgentAssetNativeField => ({
  key: "context",
  type: "enum",
  values: ["fork", "inline"],
  description: "Runs the skill in a forked subagent.",
  example: "context: fork",
  deprecated: false,
  ...overrides,
});

const SHARED_FILE = [
  {
    runtimeKind: "claude" as const,
    fields: [
      field({ key: "old", type: "string", values: [], deprecated: true }),
      field({}),
      field({ key: "license", type: "string", values: [] }),
      field({ key: "tools", type: "string_list", values: [] }),
    ],
  },
  {
    runtimeKind: "opencode" as const,
    fields: [
      field({ key: "license", type: "string", values: [] }),
      field({ key: "tools", type: "object", values: [] }),
    ],
  },
  {
    runtimeKind: "codex" as const,
    fields: [
      field({ key: "metadata.short-description", type: "string", values: [] }),
      field({ key: "name", type: "string", values: [], setBy: "name" }),
    ],
  },
];

const keys = (fields: ReadonlyArray<{ key: string; runtimes: string[] }>) =>
  fields.map(({ key, runtimes }) => [key, runtimes]);

describe("runtime fields", () => {
  test("gives the options of one runtime, with the other runtimes that read each one", () => {
    const claude = runtimeFields("claude", SHARED_FILE);

    expect(keys(claude.options)).toEqual([
      ["context", ["claude"]],
      ["license", ["claude", "opencode"]],
      ["old", ["claude"]],
    ]);
    const codex = runtimeFields("codex", SHARED_FILE);
    expect(keys(codex.options)).toEqual([["metadata.short-description", ["codex"]]]);
    expect(keys(codex.setByForm)).toEqual([["name", ["codex"]]]);
  });

  test("a key that one runtime of the file reads as an object stays in the text", () => {
    expect(keys(runtimeFields("claude", SHARED_FILE).textOnly)).toEqual([
      ["tools", ["claude", "opencode"]],
    ]);
  });

  test("a list reads and writes as comma-separated text", () => {
    expect(listText(["Read", "Grep"])).toBe("Read, Grep");
    expect(listText("Read Grep")).toBe("Read Grep");
    expect(listFromText(" Read, ,Grep ")).toEqual(["Read", "Grep"]);
  });

  test("an option reads as words, and nested options form a section of their object", () => {
    expect(optionLabel({ key: "allowed-tools" })).toBe("Allowed tools");
    expect(optionLabel({ key: "permissionMode" })).toBe("Permission mode");
    expect(optionLabel({ key: "oauth.callbackPort" })).toBe("Callback port");
    expect(optionLabel({ key: "tool_input_schema_max_bytes" })).toBe("Tool input schema max bytes");
    expect(optionLabel({ key: "bearer_token_env_var" })).toBe("Bearer token env var");
    expect(optionLabel({ key: "cwd", label: "Working folder" })).toBe("Working folder");

    const option = (key: string, deprecated = false): OptionField => ({
      ...field({ key, type: "string", values: [], deprecated }),
      runtimes: ["claude"],
    });
    const sections = optionSections([
      option("oauth.clientId"),
      option("timeout"),
      option("maxSteps", true),
      option("oauth.scopes"),
    ]);
    expect(sections.map(({ title, fields }) => [title, fields.map(({ key }) => key)])).toEqual([
      [null, ["timeout"]],
      ["OAuth", ["oauth.clientId", "oauth.scopes"]],
      ["Deprecated", ["maxSteps"]],
    ]);
  });

  test("a default shows in the unit of the field, with the whole duration when it differs", () => {
    const timeout = (defaultValue: string, unit: "ms" | "s") =>
      optionDefault(
        field({ key: "timeout", type: "number", values: [], default: defaultValue, unit }),
      );

    expect(timeout("30000", "ms")).toBe("30,000 · 30 s");
    expect(timeout("43200000", "ms")).toBe("43,200,000 · 12 h");
    expect(timeout("60", "s")).toBe("60 · 1 min");
    expect(timeout("10", "s")).toBe("10");
    expect(optionDefault(field({ key: "protocol", values: ["auto"], default: "auto" }))).toBe(
      "auto",
    );
    expect(optionDefault(field({ key: "protocol", values: ["auto"] }))).toBeNull();
  });
});
