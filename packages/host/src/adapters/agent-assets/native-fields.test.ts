import { describe, expect, test } from "bun:test";
import type { AgentAssetNativeFields } from "@openducktor/contracts";
import {
  ANTIGRAVITY_MODEL,
  CLAUDE_MODEL,
  CODEX_MODEL,
  OPENCODE_MODEL,
  SKILL_INVOCATION_KEYS,
} from "./agent-asset-settings";
import { ANTIGRAVITY_NATIVE_FIELDS } from "./antigravity-native-fields";
import { CLAUDE_NATIVE_FIELDS } from "./claude-native-fields";
import { CODEX_NATIVE_FIELDS } from "./codex-native-fields";
import { antigravityMcpDialect, claudeMcpDialect, codexMcpDialect } from "./mcp-table-dialects";
import { OPENCODE_NATIVE_FIELDS } from "./opencode-native-fields";
import { openCodeMcpDialect } from "./opencode-table-dialects";

/** The keys that the common fields of OpenDucktor own, or that a save keeps as they are. */
const owned = (
  model: ReadonlyArray<string>,
  mcp: { commonKeys: ReadonlyArray<string>; keptKeys: ReadonlyArray<string> },
) => ({
  skill: ["name", "description", ...SKILL_INVOCATION_KEYS],
  subagent: ["name", "description", "developer_instructions", "system", ...model],
  mcp_server: [...mcp.commonKeys, ...mcp.keptKeys],
});

const CATALOGS: Array<[string, AgentAssetNativeFields, ReturnType<typeof owned>]> = [
  ["Claude", CLAUDE_NATIVE_FIELDS, owned(CLAUDE_MODEL.keys, claudeMcpDialect)],
  ["Codex", CODEX_NATIVE_FIELDS, owned(CODEX_MODEL.keys, codexMcpDialect)],
  ["OpenCode", OPENCODE_NATIVE_FIELDS, owned(OPENCODE_MODEL.keys, openCodeMcpDialect)],
  ["Antigravity", ANTIGRAVITY_NATIVE_FIELDS, owned(ANTIGRAVITY_MODEL.keys, antigravityMcpDialect)],
];

describe("native field catalogs", () => {
  test.each(CATALOGS)(
    "%s offers no key that a save refuses in the native text",
    (_, catalog, keys) => {
      for (const kind of ["skill", "subagent", "mcp_server"] as const) {
        const offered = catalog[kind]
          .filter((field) => field.setBy === undefined)
          .map((field) => field.key.split(".")[0]);
        expect(offered.filter((key) => keys[kind].includes(key ?? ""))).toEqual([]);
      }
    },
  );

  test.each(CATALOGS)(
    "%s gives each key once, with the values that its type needs",
    (_, catalog) => {
      for (const kind of ["skill", "subagent", "mcp_server"] as const) {
        const keys = catalog[kind].map((field) => field.key);
        expect(new Set(keys).size).toBe(keys.length);
        for (const field of catalog[kind]) {
          if (field.type === "enum") expect(field.values.length).toBeGreaterThan(0);
        }
      }
    },
  );
});
