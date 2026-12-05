import { describe, expect, test } from "bun:test";
import type { AgentAssetDefinition, RuntimeKind } from "@openducktor/contracts";
import {
  agentAssetTargets,
  buildAgentAssetRows,
} from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import {
  addArgument,
  addSecret,
  type AgentAssetFormState,
  createFormState,
  removeArgument,
  removeSecret,
  setArgument,
  updateSecret,
  editFormState,
  localNameIssue,
  toSaveInput,
} from "./agent-asset-form-model";
import { nativeSections, runtimeChoice, setSectionOption } from "./agent-asset-form-targets";
import { NO_NATIVE_FIELDS } from "@openducktor/frontend-core/test-support/agent-asset-fixtures";

const docsContent = {
  kind: "mcp_server",
  transport: "stdio",
  command: "docs-server",
  args: ["--port", "1"],
  env: [{ key: "TOKEN" }],
  url: "",
  headers: [],
  native: { format: "json", text: '{\n  "timeout": 5\n}\n', options: {} },
} satisfies AgentAssetDefinition["content"];

const mcp = (overrides: Partial<AgentAssetDefinition> = {}): AgentAssetDefinition => ({
  id: "claude-docs",
  kind: "mcp_server",
  name: "docs",
  description: null,
  level: "repository",
  source: "repository",
  sourceLabel: null,
  path: "/repo/.mcp.json",
  readers: ["claude"],
  gitTracked: true,
  active: true,
  enabled: true,
  stateReason: null,
  actions: { edit: true, delete: true, toggle: true, toggleReason: null },
  revision: "r1",
  content: docsContent,
  ...overrides,
});

const rowsOf = (...lists: Array<[RuntimeKind, AgentAssetDefinition[]]>) =>
  buildAgentAssetRows(
    lists.map(([runtimeKind, definitions]) => ({
      runtimeKind,
      assets: {
        status: "loaded" as const,
        definitions,
        nativeFields: NO_NATIVE_FIELDS,
        creatable: [],
      },
      connections: [],
      connectionsError: null,
    })),
    "mcp_server",
  );

const noTargets = agentAssetTargets([]);

const userMcpFile = (runtimeKind: RuntimeKind) => ({
  runtimeKind,
  nativeFields: NO_NATIVE_FIELDS,
  creatable: [
    {
      kind: "mcp_server" as const,
      level: "repository" as const,
      location: `${runtimeKind}-mcp`,
      readers: [runtimeKind],
      nativeFormat: "json" as const,
      pathTemplate: `/repo/${runtimeKind}.json`,
    },
  ],
});

const save = (state: AgentAssetFormState, targets = noTargets) =>
  toSaveInput(state, nativeSections(state, targets));

describe("agent asset form", () => {
  test("an edit keeps the runtime options of the copy, and a save sends the options that remain", () => {
    const [row] = rowsOf([
      "claude",
      [
        mcp({
          content: {
            ...docsContent,
            native: { format: "json", text: "", options: { timeout: 5, alwaysLoad: true } },
          },
        }),
      ],
    ]);
    const state = editFormState({ copy: row!.copies[0]! });
    expect(state.nativeOptions.claude).toEqual({ timeout: 5, alwaysLoad: true });

    const edited = setSectionOption(state, ["claude"], "alwaysLoad", undefined);
    expect(save(edited).files[0]?.options).toEqual({ timeout: 5 });
  });

  test("an edit keeps secret values on the host and updates the edited copy only", () => {
    const codex = mcp({ id: "codex-docs", readers: ["codex"] });
    const [row] = rowsOf(["claude", [mcp()]], ["codex", [codex]]);
    const input = save(editFormState({ copy: row!.copies[0]! }));

    expect(input.level).toBe("repository");
    expect(input.draft).toMatchObject({
      kind: "mcp_server",
      command: "docs-server",
      args: ["--port", "1"],
      env: [{ key: "TOKEN", value: { keep: true } }],
    });
    expect(input.files).toEqual([
      {
        runtimes: ["claude"],
        target: { update: { runtimeKind: "claude", id: "claude-docs", revision: "r1" } },
        nativeText: '{\n  "timeout": 5\n}\n',
        options: {},
        model: null,
      },
    ]);
    expect(input.sourceCopy).toEqual({ runtimeKind: "claude", id: "claude-docs" });
  });

  test("an edit that moves to another runtime takes the files and secrets of the edited copy", () => {
    const [row] = rowsOf(["claude", [mcp()]]);
    const state = editFormState({ copy: row!.copies[0]! });
    const input = save(
      { ...state, runtimes: ["opencode"] },
      agentAssetTargets([userMcpFile("opencode")]),
    );

    expect(input.files.map(({ target }) => target)).toEqual([{ location: "opencode-mcp" }]);
    expect(input.sourceCopy).toEqual({ runtimeKind: "claude", id: "claude-docs" });
  });

  test("adding a runtime creates a new copy that takes its kept secrets from the source copy", () => {
    const [row] = rowsOf(["claude", [mcp()]]);
    const state = editFormState({ copy: row!.copies[0]!, addRuntime: "opencode" });
    const input = save(state, agentAssetTargets([userMcpFile("opencode")]));

    expect(state.runtimes).toEqual(["opencode"]);
    expect(input.files).toEqual([
      {
        runtimes: ["opencode"],
        target: { location: "opencode-mcp" },
        nativeText: "",
        options: {},
        model: null,
      },
    ]);
    expect(input.sourceCopy).toEqual({ runtimeKind: "claude", id: "claude-docs" });
  });

  test("an edit updates every copy in step, and keeps a copy that differs", () => {
    const codex = mcp({ id: "codex-docs", readers: ["codex"], path: "/repo/.codex/config.toml" });
    const opencode = mcp({
      id: "opencode-docs",
      readers: ["opencode"],
      content: { ...docsContent, command: "other-server" },
    });
    const [row] = rowsOf(["claude", [mcp()]], ["codex", [codex]], ["opencode", [opencode]]);
    const claudeCopy = row!.copies.find((copy) => copy.id === "claude-docs")!;
    const state = editFormState({ copy: claudeCopy, otherCopies: row!.copies });

    expect(state.runtimes).toEqual(["claude", "codex"]);
    expect(state.copies.opencode?.ref.id).toBe("opencode-docs");
    expect(save(state).files.map(({ target }) => "update" in target && target.update.id)).toEqual([
      "claude-docs",
      "codex-docs",
    ]);
  });

  test("an edit of an inactive copy keeps that copy as the target of its runtime", () => {
    const inactive = mcp({
      id: "opencode-inactive",
      readers: ["opencode"],
      path: "/repo/opencode.json",
      active: false,
    });
    const active = mcp({
      id: "opencode-active",
      readers: ["opencode"],
      path: "/repo/.opencode.json",
    });
    const [row] = rowsOf(["opencode", [inactive, active]]);
    const copy = row!.copies.find((item) => item.id === "opencode-inactive")!;
    const state = editFormState({ copy, otherCopies: row!.copies });

    expect(state.copies.opencode?.ref.id).toBe("opencode-inactive");
    expect(state.runtimes).toEqual(["opencode"]);
  });

  test("a runtime whose only folder another copy reaches cannot get a new copy", () => {
    const opencode = mcp({
      id: "opencode-docs",
      readers: ["opencode"],
      path: "/repo/opencode.json",
    });
    const [row] = rowsOf(["opencode", [opencode]]);
    const state = editFormState({ copy: row!.copies[0]!, otherCopies: row!.copies });
    const claudeFile = userMcpFile("claude");
    const targets = agentAssetTargets([
      {
        ...claudeFile,
        creatable: [{ ...claudeFile.creatable[0]!, readers: ["claude", "opencode"] }],
      },
    ]);

    expect(runtimeChoice(state, "claude", targets)).toEqual({
      checked: false,
      disabled: true,
      hint: "Shares a folder with OpenCode",
    });
  });

  test("an existing copy keeps the format of its file", () => {
    const agent = mcp({
      id: "opencode-reviewer",
      kind: "subagent",
      name: "reviewer",
      level: "user",
      source: "user",
      path: "/home/.config/opencode/opencode.json",
      readers: ["opencode"],
      gitTracked: false,
      content: {
        kind: "subagent",
        instructions: "Review.",
        model: { model: "openai/gpt-5.5", effort: "high" },
        native: { format: "json", text: '{ "steps": 5 }', options: {} },
      },
    });
    const [row] = buildAgentAssetRows(
      [
        {
          runtimeKind: "opencode",
          assets: {
            status: "loaded",
            definitions: [agent],
            nativeFields: NO_NATIVE_FIELDS,
            creatable: [],
          },
          connections: [],
          connectionsError: null,
        },
      ],
      "subagent",
    );

    const state = editFormState({ copy: row!.copies[0]! });
    expect(nativeSections(state, noTargets)[0]?.format).toBe("json");
    expect(save(state).files[0]?.model).toEqual({
      model: "openai/gpt-5.5",
      effort: "high",
    });
  });

  test("a new subagent uses the session model in each runtime unless one is picked", () => {
    const state = {
      ...createFormState({ kind: "subagent", level: "user", runtimes: ["claude", "codex"] }),
      name: "reviewer",
      models: { codex: { model: "gpt-5.5", effort: "high" } },
    };
    const targets = agentAssetTargets(
      (["claude", "codex"] as const).map((runtimeKind) => ({
        runtimeKind,
        nativeFields: NO_NATIVE_FIELDS,
        creatable: [
          {
            kind: "subagent" as const,
            level: "user" as const,
            location: `${runtimeKind}-agents`,
            readers: [runtimeKind],
            nativeFormat: "yaml" as const,
            pathTemplate: `/agents/${runtimeKind}/{name}.md`,
          },
        ],
      })),
    );
    expect(save(state, targets).files.map((file) => file.model)).toEqual([
      { model: null, effort: null },
      { model: "gpt-5.5", effort: "high" },
    ]);
  });

  test("argument and secret rows change by id, and others keep their place", () => {
    const [row] = rowsOf(["claude", [mcp()]]);
    const state = addArgument(editFormState({ copy: row!.copies[0]! }));
    const [first, second, added] = state.args;

    expect(setArgument(state, added!.id, "--x").args.map((arg) => arg.value)).toEqual([
      "--port",
      "1",
      "--x",
    ]);
    expect(removeArgument(state, first!.id).args).toEqual([second!, added!]);
    const secrets = addSecret(state, "env");
    const token = secrets.env[1]!;
    const named = updateSecret(secrets, "env", token.id, { key: "API" });
    expect(named.env.map((field) => field.key)).toEqual(["TOKEN", "API"]);
    expect(removeSecret(named, "env", token.id).env.map((field) => field.key)).toEqual(["TOKEN"]);
  });

  test("the reserved MCP name fails before the host check", () => {
    const state = {
      ...createFormState({ kind: "mcp_server", level: "user", runtimes: ["claude"] }),
      name: "openducktor",
    };

    expect(localNameIssue(state)).toContain("reserves the name openducktor");
    expect(localNameIssue({ ...state, name: "OpenDucktor" })).toContain("reserves the name");
    expect(localNameIssue({ ...state, kind: "skill" })).toBeNull();
  });

  test("MCP arguments keep their exact text through an unrelated edit", () => {
    const args = ["", " a ", "two\nlines"];
    const [row] = rowsOf(["claude", [mcp({ content: { ...docsContent, args } })]]);
    const state = { ...editFormState({ copy: row!.copies[0]! }), name: "docs-renamed" };

    expect(save(state).draft).toMatchObject({ args });
  });
});
