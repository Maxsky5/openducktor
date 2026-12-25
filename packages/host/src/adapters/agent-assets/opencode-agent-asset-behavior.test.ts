import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fileRecord } from "./test-support/file-record";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { OpenCodeAgentAssets, OpenCodeConfigSource } from "@openducktor/adapters-opencode-sdk";
import { Effect } from "effect";
import { parseJsonDocument } from "./native-documents";
import type { AgentAssetRecord, AgentAssetRoots } from "../../ports/runtime-agent-asset-port";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { createOpenCodeAgentAssetAdapter } from "./opencode-agent-asset-behavior";
import { SYSTEM_CONFIG_DIR } from "./opencode-asset-settings";

let base: string;
let roots: AgentAssetRoots;
let configDir: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "odt-opencode-assets-"));
  roots = { homeDir: join(base, "home"), repoRoot: join(base, "repo") };
  configDir = join(roots.homeDir, ".config", "opencode");
});

afterEach(async () => {
  await removeTestDirectory(base);
});

const put = async (path: string, text: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};

const skill = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nDo the ${name} work.\n`;

const unexpected = async (): Promise<never> => {
  throw new Error("Unexpected native call.");
};

const fixtureSources = async (): Promise<OpenCodeConfigSource[]> => {
  const repo = roots.repoRoot!;
  const sources: OpenCodeConfigSource[] = [];
  const document = async (path: string) => {
    const text = await readFile(path, "utf8").catch(() => null);
    if (text !== null) sources.push({ kind: "document", path, servers: [], policies: [] });
  };
  await document(join(configDir, "opencode.json"));
  await document(join(configDir, "opencode.jsonc"));
  sources.push({ kind: "directory", path: configDir });
  await document(join(repo, "opencode.json"));
  await document(join(repo, "opencode.jsonc"));
  await document(join(repo, ".opencode", "opencode.json"));
  await document(join(repo, ".opencode", "opencode.jsonc"));
  sources.push({ kind: "directory", path: join(repo, ".opencode") });
  return sources;
};

const nativeAssets = (overrides: Partial<OpenCodeAgentAssets> = {}): OpenCodeAgentAssets => ({
  listAgents: async () => [],
  listSkills: async () => [],
  listConfigSources: fixtureSources,
  readMcpServers: unexpected,
  startMcpSignIn: unexpected,
  ...overrides,
});

const adapterWith = (assets: OpenCodeAgentAssets) =>
  createOpenCodeAgentAssetAdapter({
    assets,
    readEnv: Effect.sync(() => ({})),
  });

const find = (
  records: ReadonlyArray<AgentAssetRecord>,
  predicate: (record: AgentAssetRecord) => boolean,
) => {
  const record = records.find(predicate);
  if (!record) throw new Error("Missing record.");
  return record;
};

describe("OpenCode agent assets", () => {
  test("lists file definitions, marks the repository copy active, and adds native extras", async () => {
    await put(join(configDir, "skills", "demo", "SKILL.md"), skill("demo", "User demo"));
    await put(
      join(roots.repoRoot!, ".opencode", "skills", "demo", "SKILL.md"),
      skill("demo", "Repo demo"),
    );
    await put(
      join(roots.homeDir, ".agents", "skills", "shared", "SKILL.md"),
      skill("shared", "Shared"),
    );
    await put(
      join(configDir, "agents", "reviewer.md"),
      "---\ndescription: Reviews\ndisabled: true\n---\n\nReview.\n",
    );
    await put(
      join(configDir, "opencode.jsonc"),
      '{\n  // servers\n  "mcp": { "servers": { "docs": { "type": "remote", "url": "https://docs.test", "disabled": true } } }\n}\n',
    );
    const adapter = adapterWith(
      nativeAssets({
        listAgents: async () => [
          { id: "reviewer", description: "Reviews", mode: "subagent", hidden: false },
        ],
        listSkills: async () => [
          {
            id: "shared",
            name: "shared",
            description: "Shared",
            path: join(roots.homeDir, ".agents", "skills", "shared", "SKILL.md"),
          },
          { id: "remote", name: "remote", description: null, path: "/index/remote/SKILL.md" },
          {
            id: "demo",
            name: "demo",
            description: "Repo demo",
            path: join(roots.repoRoot!, ".opencode", "skills", "demo", "SKILL.md"),
          },
        ],
      }),
    );

    const records = await Effect.runPromise(adapter.list(roots));

    const demos = records.filter((record) => record.kind === "skill" && record.name === "demo");
    expect(demos.map((record) => [record.level, record.active])).toEqual([
      ["user", false],
      ["repository", true],
    ]);
    const shared = find(records, (record) => record.name === "shared");
    expect(shared.readers).toEqual(["codex", "opencode"]);
    expect(records.filter((record) => record.name === "shared")).toHaveLength(1);
    const reviewer = find(records, (record) => record.name === "reviewer");
    expect([reviewer.enabled, reviewer.actions.toggle, reviewer.source]).toEqual([
      false,
      true,
      "user",
    ]);
    const docs = find(records, (record) => record.name === "docs");
    expect(docs.enabled).toBe(false);
    expect(docs.content).toMatchObject({
      kind: "mcp_server",
      transport: "remote",
      url: "https://docs.test",
    });
    const remote = find(records, (record) => record.name === "remote");
    expect([remote.source, remote.actions.toggle]).toEqual(["other", false]);
  });

  test("turns an MCP server and a subagent off and on in their own files", async () => {
    const config = join(configDir, "opencode.jsonc");
    await put(
      config,
      '{\n  // keep me\n  "mcp": { "servers": { "docs": { "type": "remote", "url": "https://docs.test" } } }\n}\n',
    );
    const agent = join(configDir, "agents", "reviewer.md");
    await put(agent, "---\n# note\ndescription: Reviews\n---\n\nReview the diff.\n");
    const adapter = adapterWith(nativeAssets());
    const list = () => Effect.runPromise(adapter.list(roots));

    const docs = find(await list(), (record) => record.name === "docs");
    await Effect.runPromise(adapter.setEnabled(roots, docs, false));
    const disabledText = await readFile(config, "utf8");
    expect(disabledText).toContain("// keep me");
    expect(disabledText).toContain('"disabled": true');
    expect(find(await list(), (record) => record.name === "docs").enabled).toBe(false);
    await Effect.runPromise(
      adapter.setEnabled(
        roots,
        find(await list(), (record) => record.name === "docs"),
        true,
      ),
    );
    expect(await readFile(config, "utf8")).not.toContain("disabled");

    await Effect.runPromise(
      adapter.setEnabled(
        roots,
        find(await list(), (record) => record.name === "reviewer"),
        false,
      ),
    );
    const agentText = await readFile(agent, "utf8");
    expect(agentText).toBe(
      "---\n# note\ndescription: Reviews\ndisabled: true\n---\n\nReview the diff.\n",
    );
    await Effect.runPromise(
      adapter.setEnabled(
        roots,
        find(await list(), (record) => record.name === "reviewer"),
        true,
      ),
    );
    expect(await readFile(agent, "utf8")).toBe(
      "---\n# note\ndescription: Reviews\n---\n\nReview the diff.\n",
    );
  });

  test("turns a skill off with a policy rule at its level", async () => {
    await put(join(configDir, "skills", "demo", "SKILL.md"), skill("demo", "Demo"));
    const userConfig = join(configDir, "opencode.json");
    await put(
      userConfig,
      '{\n  "policies": [\n    // keep bash\n    { "action": "tool.use", "resource": "bash", "effect": "allow" }\n  ]\n}\n',
    );
    const adapter = adapterWith(
      nativeAssets({
        listSkills: async () => [
          {
            id: "demo",
            name: "demo",
            description: "Demo",
            path: join(configDir, "skills", "demo", "SKILL.md"),
          },
        ],
      }),
    );
    const demo = async () =>
      find(await Effect.runPromise(adapter.list(roots)), (record) => record.name === "demo");

    await Effect.runPromise(adapter.setEnabled(roots, await demo(), false));
    const disabledText = await readFile(userConfig, "utf8");
    expect(disabledText).toContain("// keep bash");
    const disabled = parseJsonDocument(disabledText, userConfig);
    expect(disabled.policies).toEqual([
      { action: "tool.use", resource: "bash", effect: "allow" },
      { action: "skill.use", resource: "demo", effect: "deny" },
    ]);
    expect((await demo()).enabled).toBe(false);

    await Effect.runPromise(adapter.setEnabled(roots, await demo(), true));
    const enabledText = await readFile(userConfig, "utf8");
    expect(enabledText).toContain("// keep bash");
    expect(parseJsonDocument(enabledText, userConfig).policies).toEqual([
      { action: "tool.use", resource: "bash", effect: "allow" },
    ]);
    expect((await demo()).enabled).toBe(true);
  });

  test("evaluates policies from the narrowest config to the broadest", async () => {
    await put(join(configDir, "skills", "demo", "SKILL.md"), skill("demo", "Demo"));
    await put(
      join(roots.repoRoot!, ".opencode", "skills", "local", "SKILL.md"),
      skill("local", "L"),
    );
    const rootConfig = join(roots.repoRoot!, "opencode.json");
    const dotConfig = join(roots.repoRoot!, ".opencode", "opencode.jsonc");
    const userConfig = join(configDir, "opencode.json");
    await put(rootConfig, '{ "mcp": { "servers": {} } }\n');
    await put(
      dotConfig,
      '{ "policies": [{ "action": "skill.use", "resource": "demo", "effect": "deny" }] }\n',
    );
    await put(
      userConfig,
      '{ "policies": [{ "action": "skill.use", "resource": "local", "effect": "deny" }] }\n',
    );
    const records = await Effect.runPromise(adapterWith(nativeAssets()).list(roots));

    const demo = find(records, (record) => record.name === "demo");
    expect(demo.enabled).toBe(false);
    expect(demo.stateReason).toContain(dotConfig);
    expect(demo.actions.toggle).toBe(true);

    const local = find(records, (record) => record.name === "local");
    expect(local.enabled).toBe(false);
    expect(local.actions.toggle).toBe(false);
    expect(local.actions.toggleReason).toContain(userConfig);
  });

  test("lists MCP servers of config files that OpenDucktor does not edit, in load order", async () => {
    const parentConfig = join(base, "opencode.json");
    await put(parentConfig, "{}\n");
    await put(
      join(roots.repoRoot!, "opencode.json"),
      '{ "mcp": { "servers": { "docs": { "type": "remote", "url": "https://a" } } } }\n',
    );
    const parentServers = [
      {
        name: "docs",
        disabled: true,
      },
      {
        name: "parent",
        disabled: false,
      },
    ];
    const records = await Effect.runPromise(
      adapterWith(
        nativeAssets({
          listConfigSources: async () => [
            ...(await fixtureSources()),
            {
              kind: "document",
              path: parentConfig,
              servers: parentServers,
              policies: [],
            },
          ],
        }),
      ).list(roots),
    );
    const docs = records.filter((record) => record.name === "docs");
    const active = docs.find((record) => record.active);
    expect(active).toMatchObject({ source: "other", enabled: false, actions: { edit: false } });
    expect(records.find((record) => record.name === "parent")).toMatchObject({
      source: "other",
      actions: { edit: false, delete: false, toggle: false },
    });
  });

  test("applies top-level rules after experimental rules and managed rules last", async () => {
    await put(join(configDir, "skills", "demo", "SKILL.md"), skill("demo", "Demo"));
    await put(join(configDir, "skills", "locked", "SKILL.md"), skill("locked", "Locked"));
    await put(
      join(configDir, "opencode.json"),
      '{ "experimental": { "policies": [{ "action": "skill.use", "resource": "demo", "effect": "deny" }] }, "policies": [{ "action": "skill.use", "resource": "demo", "effect": "allow" }] }\n',
    );
    const records = await Effect.runPromise(
      adapterWith(
        nativeAssets({
          listConfigSources: async () => [
            {
              kind: "document",
              path: null,
              servers: [],
              policies: [{ action: "skill.use", resource: "locked", effect: "deny" }],
            },
            ...(await fixtureSources()),
          ],
        }),
      ).list(roots),
    );
    const find_ = (name: string) => find(records, (record) => record.name === name);
    expect(find_("demo").enabled).toBe(true);
    expect(find_("locked")).toMatchObject({ enabled: false, actions: { toggle: false } });
  });

  test("marks the managed MCP copy active when the managed file also loads first for policies", async () => {
    await put(
      join(roots.repoRoot!, "opencode.json"),
      '{ "mcp": { "servers": { "docs": { "type": "remote", "url": "https://a" } } } }\n',
    );
    const managed = join(SYSTEM_CONFIG_DIR, "opencode.json");
    const records = await Effect.runPromise(
      adapterWith(
        nativeAssets({
          listConfigSources: async () => [
            { kind: "document", path: managed, servers: [], policies: [] },
            ...(await fixtureSources()),
            {
              kind: "document",
              path: managed,
              servers: [
                {
                  name: "docs",
                  disabled: true,
                },
              ],
              policies: [],
            },
          ],
        }),
      ).list(roots),
    );
    const active = records.find((record) => record.name === "docs" && record.active);
    expect(active).toMatchObject({ source: "managed", enabled: false });
  });

  test("lists, toggles, and edits a V1 MCP entry at its own key", async () => {
    const file = join(roots.repoRoot!, "opencode.json");
    await put(
      file,
      '{\n  "mcp": {\n    "legacy": { "type": "local", "command": ["run"], "enabled": false },\n    "servers": { "modern": { "type": "remote", "url": "https://a" } }\n  }\n}\n',
    );
    const adapter = adapterWith(nativeAssets());
    const legacy = async () =>
      find(await Effect.runPromise(adapter.list(roots)), (record) => record.name === "legacy");
    expect(await legacy()).toMatchObject({ enabled: false, actions: { edit: true } });

    await Effect.runPromise(adapter.setEnabled(roots, await legacy(), true));
    expect(parseJsonDocument(await readFile(file, "utf8"), file)).toMatchObject({
      mcp: { legacy: { type: "local", command: ["run"] } },
    });
    expect((await legacy()).enabled).toBe(true);

    const record = await legacy();
    await Effect.runPromise(
      fileRecord(record).store.write({
        previous: fileRecord(record).entry,
        draft: {
          kind: "mcp_server",
          name: "legacy",
          transport: "stdio",
          command: "run",
          args: ["--fast"],
          env: [],
          url: "",
          headers: [],
        },
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    const saved = parseJsonDocument(await readFile(file, "utf8"), file);
    expect(saved).toMatchObject({
      mcp: { legacy: { command: ["run", "--fast"] }, servers: { modern: { type: "remote" } } },
    });
  });

  test("matches policy resources with OpenCode wildcards", async () => {
    await put(join(configDir, "skills", "team-review", "SKILL.md"), skill("team-review", "T"));
    await put(join(configDir, "skills", "team-a", "SKILL.md"), skill("team-a", "A"));
    await put(join(configDir, "skills", "solo", "SKILL.md"), skill("solo", "S"));
    await put(
      join(configDir, "opencode.json"),
      '{ "policies": [{ "action": "skill.use", "resource": "team-*", "effect": "deny" }, { "action": "skill.use", "resource": "team-?", "effect": "allow" }] }\n',
    );
    const records = await Effect.runPromise(adapterWith(nativeAssets()).list(roots));
    const enabled = (name: string) => find(records, (record) => record.name === name).enabled;
    expect(enabled("team-review")).toBe(false);
    expect(enabled("team-a")).toBe(true);
    expect(enabled("solo")).toBe(true);
  });

  test("marks the copy in the config file that OpenCode loads last as active", async () => {
    await put(
      join(roots.repoRoot!, "opencode.json"),
      '{ "mcp": { "servers": { "docs": { "type": "remote", "url": "https://a" } } } }\n',
    );
    await put(
      join(roots.repoRoot!, ".opencode", "opencode.json"),
      '{ "mcp": { "servers": { "docs": { "type": "remote", "url": "https://b", "disabled": true } } } }\n',
    );
    const records = await Effect.runPromise(adapterWith(nativeAssets()).list(roots));
    const docs = records.filter((record) => record.name === "docs");
    const active = docs.find((record) => record.active);
    expect(docs).toHaveLength(2);
    expect(active?.path?.endsWith(join("repo", ".opencode", "opencode.json"))).toBe(true);
    expect(active?.enabled).toBe(false);
  });

  test("reports MCP connection states and the servers that are still starting", async () => {
    await put(
      join(roots.repoRoot!, "opencode.json"),
      '{ "mcp": { "servers": { "fresh": { "type": "local", "command": ["fresh"] }, "off": { "type": "local", "command": ["off"], "disabled": true } } } }\n',
    );
    const directories: string[] = [];
    const adapter = adapterWith(
      nativeAssets({
        readMcpServers: async (directory) => {
          directories.push(directory);
          return [
            {
              name: "docs",
              status: { status: "needs_auth", error: "Sign in" },
              integrationId: "mcp:docs",
            },
            {
              name: "legacy",
              status: { status: "needs_auth", error: "Sign in" },
              integrationId: null,
            },
            { name: "broken", status: { status: "failed", error: "Exit 1" }, integrationId: null },
          ];
        },
      }),
    );

    const connections = await Effect.runPromise(adapter.mcpConnections(roots));

    expect(directories).toEqual([roots.repoRoot!]);
    expect(connections).toEqual([
      { name: "docs", state: "needs_sign_in", error: "Sign in", signIn: { via: "runtime" } },
      {
        name: "legacy",
        state: "needs_sign_in",
        error: "Sign in",
        signIn: { via: "cli", instructions: "Run `opencode mcp auth legacy` in a terminal." },
      },
      { name: "broken", state: "failed", error: "Exit 1", signIn: null },
      { name: "fresh", state: "connecting", error: null, signIn: null },
    ]);
  });

  test("checks names with the OpenCode rules", () => {
    const { validateName: validateOpenCodeAssetName } = adapterWith(nativeAssets());
    expect(validateOpenCodeAssetName("mcp_server", "docs_v2")).toBeNull();
    expect(validateOpenCodeAssetName("mcp_server", "docs v2")).not.toBeNull();
    expect(validateOpenCodeAssetName("skill", "pdf-tools")).toBeNull();
    expect(validateOpenCodeAssetName("skill", "PDF")).not.toBeNull();
    expect(validateOpenCodeAssetName("subagent", "code_reviewer")).toBeNull();
    expect(validateOpenCodeAssetName("subagent", "-bad")).not.toBeNull();
  });
});
