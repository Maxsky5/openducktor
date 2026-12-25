import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { OpenCodeAgentAssets, OpenCodeConfigSource } from "@openducktor/adapters-opencode-sdk";
import { Effect } from "effect";
import type { AgentAssetRecord, AgentAssetRoots } from "../../ports/runtime-agent-asset-port";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { parseJsonDocument } from "./native-documents";
import { createOpenCodeAgentAssetAdapter } from "./opencode-agent-asset-behavior";

let base: string;
let roots: AgentAssetRoots;
let configDir: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "odt-opencode-sources-"));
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

const fixtureSources = async (): Promise<OpenCodeConfigSource[]> => {
  const sources: OpenCodeConfigSource[] = [];
  for (const path of [join(configDir, "opencode.json"), join(roots.repoRoot!, "opencode.json")]) {
    const text = await readFile(path, "utf8").catch(() => null);
    if (text !== null) sources.push({ kind: "document", path, servers: [], policies: [] });
  }
  return sources;
};

const catalogSkill = (id: string, path: string) => ({ id, name: id, description: null, path });

const unexpected = async (): Promise<never> => {
  throw new Error("Unexpected native call.");
};

const adapterWith = (overrides: Partial<OpenCodeAgentAssets> = {}) =>
  createOpenCodeAgentAssetAdapter({
    assets: {
      listAgents: async () => [],
      listSkills: async () => [],
      listConfigSources: fixtureSources,
      readMcpServers: async () => [],
      startMcpSignIn: unexpected,
      ...overrides,
    },
    readEnv: Effect.sync(() => ({})),
  });

const list = (adapter: ReturnType<typeof adapterWith>) => Effect.runPromise(adapter.list(roots));

const named = (records: ReadonlyArray<AgentAssetRecord>, name: string) => {
  const found = records.filter((record) => record.name === name);
  if (found.length === 0) throw new Error(`No record named ${name}.`);
  return found;
};

describe("OpenCode config sources", () => {
  test("reads a V1 server named servers as a server and keeps its values masked", async () => {
    await put(
      join(roots.repoRoot!, "opencode.json"),
      '{ "mcp": { "servers": { "type": "local", "command": ["run"], "environment": { "TOKEN": "SENTINEL" } } } }\n',
    );
    const records = await list(adapterWith());
    const [server] = named(records, "servers");
    expect(server?.content).toMatchObject({ env: [{ key: "TOKEN" }] });
    expect(JSON.stringify(server?.content?.native)).not.toContain("SENTINEL");
    expect(records.some((record) => record.name === "environment")).toBe(false);
  });

  test("skips a legacy servers member with a Boolean enabled, as OpenCode does", async () => {
    await put(
      join(roots.repoRoot!, "opencode.json"),
      '{ "mcp": { "servers": { "enabled": false, "environment": { "TOKEN": "SENTINEL" } } } }\n',
    );
    const records = await list(adapterWith());
    expect(records.filter((record) => record.kind === "mcp_server")).toEqual([]);
    expect(JSON.stringify(records)).not.toContain("SENTINEL");
  });

  test("decodes file policies as OpenCode does, and uses its rules for substitutions", async () => {
    const config = join(roots.repoRoot!, "opencode.json");
    const server = '"mcp": { "servers": { "docs": { "type": "remote", "url": "https://a" } } }';
    await put(
      config,
      `{ "policies": [{ "action": "mcp.use", "resource": "docs", "effect": "deny" }, { "action": "mcp.use", "resource": "docs", "effect": "typo" }], ${server} }\n`,
    );
    expect(named(await list(adapterWith()), "docs")[0]?.enabled).toBe(false);

    await put(
      config,
      `{ "policies": [{ "action": "mcp.use", "resource": "{env:SERVER_NAME}", "effect": "deny" }], ${server} }\n`,
    );
    const resolved = adapterWith({
      listConfigSources: async () => [
        {
          kind: "document",
          path: config,
          servers: [
            {
              name: "docs",
              disabled: false,
            },
          ],
          policies: [{ action: "mcp.use", resource: "docs", effect: "deny" }],
        },
      ],
    });
    expect(named(await list(resolved), "docs")[0]?.enabled).toBe(false);
  });

  test("shows an entry with a protocol that OpenCode does not accept as not loaded", async () => {
    await put(
      join(roots.repoRoot!, "opencode.json"),
      '{ "mcp": { "servers": { "docs": { "type": "remote", "url": "https://a", "protocol": "invalid" } } } }\n',
    );
    const adapter = adapterWith();
    const [docs] = named(await list(adapter), "docs");
    expect(docs).toMatchObject({ enabled: false, actions: { toggle: false } });
    expect(docs?.stateReason).toContain("protocol");
  });

  test("keeps the loaded user copy active when OpenCode drops the repository copy", async () => {
    const userConfig = join(configDir, "opencode.json");
    const repoConfig = join(roots.repoRoot!, "opencode.json");
    await put(
      userConfig,
      '{ "mcp": { "servers": { "docs": { "type": "remote", "url": "https://a" } } } }\n',
    );
    await put(
      repoConfig,
      '{ "mcp": { "servers": { "docs": { "type": "remote", "url": "https://b", "protocol": "invalid" } } } }\n',
    );
    const records = await list(
      adapterWith({
        listConfigSources: async () => [
          {
            kind: "document",
            path: userConfig,
            servers: [
              {
                name: "docs",
                disabled: false,
              },
            ],
            policies: [],
          },
          { kind: "document", path: repoConfig, servers: [], policies: [] },
        ],
      }),
    );
    const active = named(records, "docs").find((record) => record.active);
    expect(active).toMatchObject({ level: "user", enabled: true });
  });

  test("never marks a subagent active when OpenCode uses a primary agent of that name", async () => {
    const userConfig = join(configDir, "opencode.json");
    await put(userConfig, '{ "agents": { "helper": { "mode": "subagent" } } }\n');
    const repoConfig = join(roots.repoRoot!, "opencode.json");
    const adapter = adapterWith({
      listAgents: async () => [{ id: "helper", description: null, mode: "primary", hidden: false }],
      listConfigSources: async () => [
        {
          kind: "document",
          path: userConfig,
          servers: [],
          policies: [],
        },
        {
          kind: "document",
          path: repoConfig,
          servers: [],
          policies: [],
        },
      ],
    });
    for (const repoText of [
      '{ "agents": { "helper": { "mode": "primary" } } }\n',
      '{ "agents": { "helper": { "mode": "primary" } }, "mcp": { "servers": { "x": { "type": "remote", "url": "https://a", "disabled": {env:QA_OFF} } } } }\n',
    ]) {
      await put(repoConfig, repoText);
      const helpers = named(await list(adapter), "helper");
      expect(helpers.some((record) => record.active)).toBe(false);
      expect(helpers.find((record) => record.level === "user")?.stateReason).toContain(
        "primary agent",
      );
    }
  });

  test("reads MCP state when the agent catalog fails", async () => {
    let read = false;
    const adapter = adapterWith({
      listAgents: unexpected,
      readMcpServers: async () => {
        read = true;
        return [];
      },
    });
    expect(await Effect.runPromise(adapter.mcpConnections(roots))).toEqual([]);
    expect(read).toBe(true);
  });

  test("reads files without the agent catalog for file-only operations", async () => {
    const adapter = adapterWith({ listAgents: unexpected });
    expect(await Effect.runPromise(adapter.list(roots, { filesOnly: true }))).toBeDefined();
  });

  test("toggles a Markdown agent in the format that OpenCode reads it in", async () => {
    const agents = join(roots.repoRoot!, ".opencode", "agents");
    await put(join(agents, "colon.md"), "---\ndescription: Review: commits\n---\nBody\n");
    await put(join(agents, "legacy.md"), "---\ntemperature: 0.25\nmodel: custom\n---\nBody\n");
    const adapter = adapterWith({
      listConfigSources: async () => [
        { kind: "directory", path: join(roots.repoRoot!, ".opencode") },
      ],
    });
    for (const name of ["colon", "legacy"]) {
      const [record] = named(await list(adapter), name);
      await Effect.runPromise(adapter.setEnabled(roots, record!, false));
      expect(named(await list(adapter), name)[0]).toMatchObject({
        enabled: false,
        stateReason: expect.not.stringContaining("does not load"),
      });
    }
    expect(await readFile(join(agents, "legacy.md"), "utf8")).toContain("disable: true");
    expect(await readFile(join(agents, "legacy.md"), "utf8")).not.toContain("disabled");
  });

  test("keeps the list and MCP state when one config file does not parse", async () => {
    await put(
      join(roots.repoRoot!, "opencode.json"),
      '{ "mcp": { "servers": { "docs": { "type": "remote", "url": "https://a" } } } }\n',
    );
    await put(join(roots.repoRoot!, "opencode.jsonc"), "{ not json\n");
    let mcpRead = false;
    const adapter = adapterWith({
      readMcpServers: async () => {
        mcpRead = true;
        return [];
      },
    });
    expect(named(await list(adapter), "docs")).toBeDefined();
    await Effect.runPromise(adapter.mcpConnections(roots));
    expect(mcpRead).toBe(true);
  });

  test("keeps the repository level of a config folder that links outside the repository", async () => {
    const opencode = join(roots.repoRoot!, ".opencode");
    const preset = join(base, "preset");
    const repoConfig = join(roots.repoRoot!, "opencode.json");
    const userConfig = join(configDir, "opencode.json");
    await put(join(preset, "skills", "review", "SKILL.md"), "---\ndescription: R\n---\nBody\n");
    await put(repoConfig, "{}");
    await symlink(preset, opencode);
    await put(userConfig, "{}");
    const adapter = adapterWith({
      listConfigSources: async () => [
        { kind: "directory", path: configDir },
        { kind: "document", path: userConfig, servers: [], policies: [] },
        { kind: "document", path: repoConfig, servers: [], policies: [] },
        { kind: "directory", path: opencode },
      ],
      listSkills: async () => [
        {
          id: "review",
          name: "review",
          description: "R",
          path: join(opencode, "skills", "review", "SKILL.md"),
        },
      ],
    });
    const [review] = named(await list(adapter), "review");
    expect(review).toMatchObject({ level: "repository", active: true, actions: { toggle: true } });
    await Effect.runPromise(adapter.setEnabled(roots, review!, false));
    expect(await readFile(repoConfig, "utf8")).toContain('"effect": "deny"');
    expect(await readFile(userConfig, "utf8")).toBe("{}");
  });

  test("keeps a turned-off agent active, so it can be turned on again", async () => {
    const agents = join(roots.repoRoot!, ".opencode", "agents");
    await put(join(agents, "review.md"), "---\ndescription: R\ndisabled: true\n---\nBody\n");
    const records = await list(
      adapterWith({
        listConfigSources: async () => [
          { kind: "directory", path: join(roots.repoRoot!, ".opencode") },
        ],
        listAgents: async () => [],
      }),
    );
    expect(named(records, "review")).toMatchObject([
      { active: true, enabled: false, actions: { toggle: true } },
    ]);
  });

  test("lists a catalog subagent that no store holds, read-only", async () => {
    const records = await list(
      adapterWith({
        listAgents: async () => [
          { id: "explore", description: "E", mode: "subagent", hidden: false },
          { id: "build", description: "B", mode: "primary", hidden: false },
        ],
      }),
    );
    expect(named(records, "explore")).toMatchObject([
      {
        active: true,
        path: null,
        source: "bundled",
        level: null,
        content: null,
        actions: { edit: false, toggle: false },
      },
    ]);
    expect(records.some((record) => record.name === "build")).toBe(false);
  });

  test("marks the skill copy that the catalog names as active", async () => {
    const opencode = join(roots.repoRoot!, ".opencode");
    const userReview = join(configDir, "skills", "review", "SKILL.md");
    await put(userReview, "---\ndescription: R\n---\nBody\n");
    await put(join(opencode, "skills", "review", "SKILL.md"), "---\ndescription: R\n---\nBody\n");
    await put(join(opencode, "skills", "plan", "SKILL.md"), "---\ndescription: P\n---\nBody\n");
    const records = await list(
      adapterWith({
        listConfigSources: async () => [
          { kind: "directory", path: configDir },
          { kind: "directory", path: opencode },
        ],
        listSkills: async () => [catalogSkill("review", userReview)],
      }),
    );
    expect(named(records, "review").find((record) => record.active)).toMatchObject({
      level: "user",
      actions: { toggle: true },
    });
    expect(named(records, "review").find((record) => !record.active)).toMatchObject({
      level: "repository",
      actions: { toggle: false, toggleReason: expect.stringContaining("another copy") },
    });
    expect(named(records, "plan")).toMatchObject([
      {
        stateReason: expect.stringContaining("does not load"),
        active: false,
        actions: { toggle: false, toggleReason: expect.stringContaining("does not load") },
      },
    ]);
  });

  test("keeps the store order for a skill that a policy turns off", async () => {
    const opencode = join(roots.repoRoot!, ".opencode");
    const repoConfig = join(roots.repoRoot!, "opencode.json");
    const deny = { action: "skill.use", resource: "review", effect: "deny" };
    await put(join(configDir, "skills", "review", "SKILL.md"), "---\ndescription: R\n---\nBody\n");
    await put(join(opencode, "skills", "review", "SKILL.md"), "---\ndescription: R\n---\nBody\n");
    await put(repoConfig, JSON.stringify({ policies: [deny] }));
    const records = await list(
      adapterWith({
        listConfigSources: async () => [
          { kind: "directory", path: configDir },
          {
            kind: "document",
            path: repoConfig,
            servers: [],
            policies: [deny],
          },
          { kind: "directory", path: opencode },
        ],
      }),
    );
    expect(named(records, "review").find((record) => record.active)).toMatchObject({
      level: "repository",
      enabled: false,
      actions: { toggle: true },
    });
  });

  test("lists a catalog skill that no store holds, read-only, at the level of its path", async () => {
    const repoConfig = join(roots.repoRoot!, "opencode.json");
    const lint = join(roots.repoRoot!, "extra", "lint", "SKILL.md");
    await put(lint, "---\ndescription: L\n---\nBody\n");
    await put(repoConfig, JSON.stringify({ skills: ["extra"] }));
    const records = await list(
      adapterWith({
        listConfigSources: async () => [
          {
            kind: "document",
            path: repoConfig,
            servers: [],
            policies: [],
          },
        ],
        listSkills: async () => [catalogSkill("lint", lint)],
      }),
    );
    expect(named(records, "lint")).toMatchObject([
      { level: "repository", active: true, enabled: true, path: lint, actions: { toggle: false } },
    ]);
  });

  test("withholds a toggle whose rule would match another skill on Windows", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      await put(
        join(configDir, "skills", "Review", "SKILL.md"),
        "---\ndescription: R\n---\nBody\n",
      );
      await put(
        join(roots.repoRoot!, ".opencode", "skills", "review", "SKILL.md"),
        "---\ndescription: r\n---\nBody\n",
      );
      const records = await list(
        adapterWith({
          listConfigSources: async () => [
            { kind: "directory", path: configDir },
            { kind: "directory", path: join(roots.repoRoot!, ".opencode") },
          ],
          listSkills: async () => [
            catalogSkill("Review", join(configDir, "skills", "Review", "SKILL.md")),
            catalogSkill(
              "review",
              join(roots.repoRoot!, ".opencode", "skills", "review", "SKILL.md"),
            ),
          ],
        }),
      );
      const [upper] = named(records, "Review");
      expect(upper?.actions.toggle).toBe(false);
      expect(upper?.actions.toggleReason).toContain("would also match review");
    } finally {
      if (platform) Object.defineProperty(process, "platform", platform);
    }
  });

  test("reads an existing skill policy with the OpenCode wildcard rules", async () => {
    const repoConfig = join(roots.repoRoot!, "opencode.json");
    await put(
      join(roots.repoRoot!, ".opencode", "skills", "review", "SKILL.md"),
      "---\ndescription: R\n---\nBody\n",
    );
    const deny = { action: "skill.use", resource: "review *", effect: "deny" };
    await put(repoConfig, JSON.stringify({ policies: [deny] }));
    const records = await list(
      adapterWith({
        listConfigSources: async () => [
          { kind: "directory", path: join(roots.repoRoot!, ".opencode") },
          {
            kind: "document",
            path: repoConfig,
            servers: [],
            policies: [deny],
          },
        ],
      }),
    );
    expect(named(records, "review")).toMatchObject([{ active: true, enabled: false }]);
  });

  test("shows an MCP server that a policy denies as off, with no toggle and no startup", async () => {
    await put(
      join(roots.repoRoot!, "opencode.json"),
      '{ "policies": [{ "action": "mcp.use", "resource": "docs", "effect": "deny" }], "mcp": { "servers": { "docs": { "type": "remote", "url": "https://a" } } } }\n',
    );
    const adapter = adapterWith();
    const [docs] = named(await list(adapter), "docs");
    expect(docs).toMatchObject({ enabled: false, actions: { toggle: false } });
    expect(await Effect.runPromise(adapter.mcpConnections(roots))).toEqual([]);
  });

  test("turns off the V1 entry that the user picked when a V2 entry has the same name", async () => {
    const file = join(roots.repoRoot!, "opencode.json");
    await put(
      file,
      '{ "mcp": { "docs": { "type": "remote", "url": "https://v1" }, "servers": { "docs": { "type": "remote", "url": "https://v2" } } } }\n',
    );
    const adapter = adapterWith();
    const v1 = named(await list(adapter), "docs").find(
      (record) => record.content?.kind === "mcp_server" && record.content.url === "https://v1",
    );
    await Effect.runPromise(adapter.setEnabled(roots, v1!, false));
    expect(parseJsonDocument(await readFile(file, "utf8"), file)).toMatchObject({
      mcp: { docs: { enabled: false }, servers: { docs: { url: "https://v2" } } },
    });
    expect(JSON.stringify(parseJsonDocument(await readFile(file, "utf8"), file))).not.toContain(
      '"disabled"',
    );
  });

  test("keeps two config sources without a file apart, and the later one wins", async () => {
    const pathless = (disabled: boolean): OpenCodeConfigSource => ({
      kind: "document",
      path: null,
      servers: [
        {
          name: "docs",
          disabled,
        },
      ],
      policies: [],
    });
    const records = await list(
      adapterWith({ listConfigSources: async () => [pathless(false), pathless(true)] }),
    );
    const docs = named(records, "docs");
    expect(new Set(docs.map((record) => record.id)).size).toBe(2);
    expect(docs.find((record) => record.active)?.enabled).toBe(false);
  });
});
