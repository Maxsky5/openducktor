import type { AgentAssetStore } from "../../ports/runtime-agent-asset-port";
import { CODEX_MODEL } from "./agent-asset-settings";
import { definitionFields, issue, type StoreBase } from "./asset-store-support";
import { optionChanges, optionKeysOf, readOptions, withoutOptions } from "./native-options";
import {
  createFileEntryStore,
  type FileCodec,
  filesWith,
  ownedIssues,
  subagentSettings,
} from "./asset-stores";
import {
  formatTomlFields,
  type JsonObject,
  mergeNativeFields,
  parseTomlDocument,
  patchTomlDocument,
} from "./native-documents";

const CODEX_AGENT_COMMON = ["name", "description", "developer_instructions"];
const codexAgentSettings = subagentSettings(CODEX_MODEL);
const CODEX_AGENT_OWNED = [...CODEX_AGENT_COMMON, ...codexAgentSettings.keys];

const codexAgentCodec = (optionKeys: ReadonlyArray<string>): FileCodec<JsonObject> => ({
  kind: "subagent",
  format: "toml",
  read: (text, path) => {
    const document = parseTomlDocument(text, path);
    const common = definitionFields(document);
    const options = readOptions(document, optionKeys);
    const native = withoutOptions(
      Object.fromEntries(
        Object.entries(document).filter(([field]) => !CODEX_AGENT_OWNED.includes(field)),
      ),
      options,
    );
    return {
      document,
      name: common.name,
      description: common.description,
      content: codexAgentSettings.content(document, common.developer_instructions ?? "", {
        format: "toml",
        text: formatTomlFields(native),
        options,
      }),
      disabled: false,
    };
  },
  validate: (draft, nativeText, model, options) => [
    ...ownedIssues(
      () => parseTomlDocument(nativeText, "The native text"),
      CODEX_AGENT_OWNED,
      codexAgentSettings,
      model,
      options,
    ),
    ...(draft.kind !== "mcp_server" && draft.instructions.trim() === ""
      ? [issue("instructions", "Codex needs instructions for a subagent.")]
      : []),
  ],
  render: (current, draft, nativeText, model, options) => {
    const native = parseTomlDocument(nativeText, "The native text");
    const updated = mergeNativeFields({
      previous: current?.document ?? {},
      common: {
        name: draft.name,
        description: draft.description,
        developer_instructions: draft.instructions.replace(/\s+$/u, ""),
        ...codexAgentSettings.fields(draft, model),
        ...Object.fromEntries(optionChanges(optionKeys, options, current?.document ?? {}, native)),
      },
      native,
      kept: [],
    });
    return patchTomlDocument(current?.text ?? "", updated);
  },
});

export const createCodexAgentStore = (input: StoreBase & { path: string }): AgentAssetStore =>
  createFileEntryStore({
    ...input,
    layout: filesWith(".toml"),
    codec: codexAgentCodec(optionKeysOf(input.readers, "subagent")),
  });
