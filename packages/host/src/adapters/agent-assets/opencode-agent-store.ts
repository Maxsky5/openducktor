import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { AgentAssetStore } from "../../ports/runtime-agent-asset-port";
import { OPENCODE_MODEL } from "./agent-asset-settings";
import { editAssetFile } from "./asset-files";
import { parseOrFix, type StoreBase } from "./asset-store-support";
import { createMarkdownAgentStore } from "./asset-stores";
import {
  type JsonObject,
  markdownText,
  parseOpenCodeMarkdownDocument,
  yamlFields,
} from "./native-documents";

const missingFile = (file: string) =>
  new HostValidationError({
    field: "path",
    message: `${file} no longer exists. Reload the agent assets.`,
  });

const CURRENT_KEYS = new Set([
  "name",
  "variant",
  "model",
  "request",
  "system",
  "description",
  "mode",
  "hidden",
  "color",
  "steps",
  "disabled",
  "permissions",
]);
const CURRENT_ONLY_KEYS = ["permissions", "request", "system", "disabled"];

/**
 * OpenCode reads a Markdown agent with an unknown field and no current-only field as a legacy
 * file, which turns itself off with `disable`. A current file uses `disabled`.
 */
const offFlag = (fields: JsonObject) => {
  const keys = Object.keys(fields);
  const legacy =
    keys.some((key) => !CURRENT_KEYS.has(key)) &&
    !keys.some((key) => CURRENT_ONLY_KEYS.includes(key));
  return legacy ? "disable" : "disabled";
};

export const createOpenCodeAgentStore = (input: StoreBase & { path: string }): AgentAssetStore => {
  const store = createMarkdownAgentStore({
    ...input,
    nameFrom: "frontmatter",
    parse: parseOpenCodeMarkdownDocument,
    model: OPENCODE_MODEL,
    newEntryFields: { mode: "subagent" },
  });
  return {
    ...store,
    setEnabled: (entry, enabled) =>
      editAssetFile(entry.path, input.root, (text, exists) =>
        exists
          ? parseOrFix("frontmatter", entry.path, () => {
              const { frontmatter, body } = parseOpenCodeMarkdownDocument(text, entry.path);
              if (enabled) {
                frontmatter.delete("disable");
                frontmatter.delete("disabled");
              } else {
                frontmatter.set(offFlag(yamlFields(frontmatter)), true);
              }
              return markdownText(frontmatter, body);
            })
          : Effect.fail(missingFile(entry.path)),
      ),
  };
};
