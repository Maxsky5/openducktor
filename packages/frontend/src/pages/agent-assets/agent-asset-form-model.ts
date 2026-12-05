import {
  type AgentAssetOptions,
  type AgentAssetDefinitionKey,
  type AgentAssetDefinitionRef,
  type AgentAssetDraft,
  type AgentAssetKind,
  type AgentAssetLevel,
  type AgentAssetMcpTransport,
  type AgentAssetModelChoice,
  type AgentAssetNativeFormat,
  type AgentAssetSaveInput,
  type AgentAssetSecretInput,
  type AgentAssetSkillInvocation,
  RESERVED_AGENT_ASSET_MCP_NAME,
  type RuntimeKind,
  AGENT_ASSET_RUNTIME_KINDS,
  type AgentAssetDefinition,
} from "@openducktor/contracts";
import {
  type AgentAssetCopy,
  copyRuntimes,
} from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import type { NativeSection } from "./agent-asset-form-targets";

export type SecretField = {
  id: string;
  key: string;
  value: { keep: true } | { set: string };
};

export type ArgumentField = { id: string; value: string };

type FormCopy = {
  ref: AgentAssetDefinitionRef;
  path: string | null;
  gitTracked: boolean;
  format: AgentAssetNativeFormat;
};

export type AgentAssetFormState = {
  mode: "create" | "edit";
  kind: AgentAssetKind;
  level: AgentAssetLevel;
  runtimes: RuntimeKind[];
  copies: Partial<Record<RuntimeKind, FormCopy>>;
  elsewhere: RuntimeKind[];
  differs: RuntimeKind[];
  name: string;
  description: string;
  instructions: string;
  transport: AgentAssetMcpTransport;
  command: string;
  args: ArgumentField[];
  env: SecretField[];
  url: string;
  headers: SecretField[];
  invocation: AgentAssetSkillInvocation;
  models: Partial<Record<RuntimeKind, AgentAssetModelChoice>>;
  nativeTexts: Partial<Record<RuntimeKind, string>>;
  /** The runtime options for each runtime. Runtimes that read one file share them. */
  nativeOptions: Partial<Record<RuntimeKind, AgentAssetOptions>>;
  /** The copy that gives its kept secret values to a new copy, when the form adds a runtime. */
  sourceCopy: AgentAssetDefinitionKey | null;
};

export const SESSION_MODEL: AgentAssetModelChoice = { model: null, effort: null };

let secretId = 0;
const nextSecretId = () => `secret-${++secretId}`;

let argumentId = 0;
const newArgumentField = (value = ""): ArgumentField => ({
  id: `argument-${++argumentId}`,
  value,
});

const newSecretField = (): SecretField => ({
  id: nextSecretId(),
  key: "",
  value: { set: "" },
});

export const addArgument = (state: AgentAssetFormState): AgentAssetFormState => ({
  ...state,
  args: [...state.args, newArgumentField()],
});

export const setArgument = (
  state: AgentAssetFormState,
  id: string,
  value: string,
): AgentAssetFormState => ({
  ...state,
  args: state.args.map((arg) => (arg.id === id ? { ...arg, value } : arg)),
});

export const removeArgument = (state: AgentAssetFormState, id: string): AgentAssetFormState => ({
  ...state,
  args: state.args.filter((arg) => arg.id !== id),
});

export type SecretList = "env" | "headers";

export const addSecret = (state: AgentAssetFormState, list: SecretList): AgentAssetFormState => ({
  ...state,
  [list]: [...state[list], newSecretField()],
});

export const updateSecret = (
  state: AgentAssetFormState,
  list: SecretList,
  id: string,
  change: Partial<Pick<SecretField, "key" | "value">>,
): AgentAssetFormState => ({
  ...state,
  [list]: state[list].map((field) => (field.id === id ? { ...field, ...change } : field)),
});

export const removeSecret = (
  state: AgentAssetFormState,
  list: SecretList,
  id: string,
): AgentAssetFormState => ({
  ...state,
  [list]: state[list].filter((field) => field.id !== id),
});

export const createFormState = (input: {
  kind: AgentAssetKind;
  level: AgentAssetLevel;
  runtimes: RuntimeKind[];
}): AgentAssetFormState => ({
  mode: "create",
  kind: input.kind,
  level: input.level,
  runtimes: input.runtimes,
  copies: {},
  elsewhere: [],
  differs: [],
  name: "",
  description: "",
  instructions: "",
  transport: "stdio",
  command: "",
  args: [],
  env: [],
  url: "",
  headers: [],
  invocation: "agent_and_user",
  models: {},
  nativeTexts: {},
  nativeOptions: {},
  sourceCopy: null,
});

const sharedFields = (definition: AgentAssetDefinition): string => {
  const { content } = definition;
  if (!content) return "";
  const common =
    content.kind === "mcp_server"
      ? {
          transport: content.transport,
          command: content.command,
          args: content.args,
          url: content.url,
          env: content.env.map(({ key }) => key),
          headers: content.headers.map(({ key }) => key),
        }
      : {
          instructions: content.instructions.trim(),
          invocation: content.kind === "skill" ? content.invocation : null,
        };
  return JSON.stringify({ description: (definition.description ?? "").trim(), ...common });
};

const sourceCopyOf = (copy: AgentAssetCopy): AgentAssetDefinitionKey => {
  const runtimeKind = copyRuntimes(copy)[0];
  const own = runtimeKind && copy.byRuntime[runtimeKind];
  if (!runtimeKind || !own) throw new Error(`No runtime lists the copy ${copy.id}.`);
  return { runtimeKind, id: own.id };
};

export const editFormState = (input: {
  copy: AgentAssetCopy;
  addRuntime?: RuntimeKind;
  otherCopies?: readonly AgentAssetCopy[];
}): AgentAssetFormState => {
  const { definition } = input.copy;
  const { content, level } = definition;
  if (!content || !level) throw new Error("Only an editable copy can fill the form.");
  const copies: Partial<Record<RuntimeKind, FormCopy>> = {};
  const nativeTexts: Partial<Record<RuntimeKind, string>> = {};
  const nativeOptions: Partial<Record<RuntimeKind, AgentAssetOptions>> = {};
  const models: Partial<Record<RuntimeKind, AgentAssetModelChoice>> = {};
  const checked = new Set<RuntimeKind>();
  const differs = new Set<RuntimeKind>();
  const edited = sharedFields(definition);
  const others = (input.otherCopies ?? []).filter(
    (other) =>
      other.id !== input.copy.id &&
      other.definition.level === level &&
      other.definition.content !== null,
  );
  // The copy that the user picked keeps its runtimes. Of the other copies, the active one wins.
  const picked = new Set(copyRuntimes(input.copy));
  for (const copy of [input.copy, ...others]) {
    const inStep = copy === input.copy || sharedFields(copy.definition) === edited;
    for (const runtimeKind of copyRuntimes(copy)) {
      if (copy !== input.copy && picked.has(runtimeKind)) continue;
      if (copies[runtimeKind] !== undefined && !copy.activeIn.includes(runtimeKind)) continue;
      const own = copy.byRuntime[runtimeKind] ?? copy.definition;
      if (!own.content) continue;
      if (own.content.kind === "subagent") models[runtimeKind] = own.content.model;
      copies[runtimeKind] = {
        ref: { runtimeKind, id: own.id, revision: own.revision },
        path: own.path,
        gitTracked: own.gitTracked,
        format: own.content.native.format,
      };
      nativeTexts[runtimeKind] = own.content.native.text;
      nativeOptions[runtimeKind] = own.content.native.options;
      if (inStep) differs.delete(runtimeKind);
      else differs.add(runtimeKind);
      if (input.addRuntime === undefined && inStep) checked.add(runtimeKind);
      else checked.delete(runtimeKind);
    }
  }
  if (input.addRuntime) {
    checked.add(input.addRuntime);
    if (copies[input.addRuntime] === undefined) {
      nativeTexts[input.addRuntime] = "";
      nativeOptions[input.addRuntime] = {};
    }
  }
  const runtimes = AGENT_ASSET_RUNTIME_KINDS.filter((runtimeKind) => checked.has(runtimeKind));
  const otherLevel = new Set(
    (input.otherCopies ?? [])
      .filter((other) => other.definition.level !== level)
      .flatMap((other) => copyRuntimes(other)),
  );
  const keep = (key: string): SecretField => ({ id: nextSecretId(), key, value: { keep: true } });
  const base = {
    mode: "edit" as const,
    kind: definition.kind,
    level,
    runtimes,
    copies,
    elsewhere: AGENT_ASSET_RUNTIME_KINDS.filter(
      (runtimeKind) => copies[runtimeKind] === undefined && otherLevel.has(runtimeKind),
    ),
    differs: AGENT_ASSET_RUNTIME_KINDS.filter((runtimeKind) => differs.has(runtimeKind)),
    name: definition.name,
    description: definition.description ?? "",
    invocation: content.kind === "skill" ? content.invocation : ("agent_and_user" as const),
    models,
    nativeTexts,
    nativeOptions,
    sourceCopy: input.addRuntime ? sourceCopyOf(input.copy) : null,
  };
  if (content.kind === "mcp_server") {
    return {
      ...base,
      instructions: "",
      transport: content.transport,
      command: content.command,
      args: content.args.map((arg) => newArgumentField(arg)),
      env: content.env.map(({ key }) => keep(key)),
      url: content.url,
      headers: content.headers.map(({ key }) => keep(key)),
    };
  }
  return {
    ...base,
    instructions: content.instructions,
    transport: "stdio",
    command: "",
    args: [],
    env: [],
    url: "",
    headers: [],
  };
};

const toSecretInputs = (fields: SecretField[]): AgentAssetSecretInput[] =>
  fields.map((field) => ({ key: field.key.trim(), value: field.value }));

const toDraft = (state: AgentAssetFormState): AgentAssetDraft => {
  const name = state.name.trim();
  if (state.kind === "mcp_server") {
    return {
      kind: "mcp_server",
      name,
      transport: state.transport,
      command: state.transport === "stdio" ? state.command.trim() : "",
      args: state.transport === "stdio" ? state.args.map((arg) => arg.value) : [],
      env: state.transport === "stdio" ? toSecretInputs(state.env) : [],
      url: state.transport === "remote" ? state.url.trim() : "",
      headers: state.transport === "remote" ? toSecretInputs(state.headers) : [],
    };
  }
  if (state.kind === "skill") {
    return {
      kind: "skill",
      name,
      description: state.description,
      instructions: state.instructions,
      invocation: state.invocation,
    };
  }
  return {
    kind: "subagent",
    name,
    description: state.description,
    instructions: state.instructions,
  };
};

/** The save input: one file for each native section, as the host writes them. */
export const toSaveInput = (
  state: AgentAssetFormState,
  sections: readonly NativeSection[],
): Omit<AgentAssetSaveInput, "workspace"> => ({
  level: state.level,
  draft: toDraft(state),
  files: sections.map((section) => ({
    runtimes: [...section.runtimes],
    target: section.target,
    nativeText: section.text,
    options: section.options,
    model:
      state.kind === "subagent"
        ? (state.models[section.runtimes[0] ?? "claude"] ?? SESSION_MODEL)
        : null,
  })),
  ...(state.sourceCopy && { sourceCopy: state.sourceCopy }),
});

export const localNameIssue = (state: AgentAssetFormState): string | null => {
  const name = state.name.trim();
  if (!name) return "Enter a name.";
  if (state.kind === "mcp_server" && name.toLowerCase() === RESERVED_AGENT_ASSET_MCP_NAME) {
    return `OpenDucktor reserves the name ${RESERVED_AGENT_ASSET_MCP_NAME}. Choose another name.`;
  }
  return null;
};
