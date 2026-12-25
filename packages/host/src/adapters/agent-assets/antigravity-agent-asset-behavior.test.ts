import { afterEach, describe, expect, test } from "bun:test";
import { fileRecord } from "./test-support/file-record";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import type {
  AgentAssetRecord,
  AgentAssetRoots,
  ResolvedAgentAssetDraft,
} from "../../ports/runtime-agent-asset-port";
import { createAntigravityAgentAssetAdapter } from "./antigravity-agent-asset-behavior";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(
    folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })),
  );
});

const setup = async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "odt-antigravity-assets-")));
  folders.push(root);
  const home = join(root, "home");
  const repo = join(root, "repo");
  await mkdir(home, { recursive: true });
  await mkdir(repo, { recursive: true });
  const config = join(home, ".gemini", "config");
  const port = createAntigravityAgentAssetAdapter({ readEnv: Effect.sync(() => ({})) });
  return { home, repo, config, port, roots: { homeDir: home, repoRoot: repo } };
};

const write = async (path: string, text: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};
const skill = (folder: string, name: string, description = name) =>
  write(
    join(folder, name, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\nBody\n`,
  );

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const copies = (records: ReadonlyArray<AgentAssetRecord>, name: string) =>
  records.filter((record) => record.name === name);
const active = (records: ReadonlyArray<AgentAssetRecord>, name: string) => {
  const record = copies(records, name).find((candidate) => candidate.active);
  if (!record) throw new Error(`No active copy of ${name}`);
  return record;
};

const newStore = async (
  port: ReturnType<typeof createAntigravityAgentAssetAdapter>,
  roots: AgentAssetRoots,
  kind: AgentAssetRecord["kind"],
  level: AgentAssetRecord["level"] & {},
) => {
  const [store] = (await run(port.stores(roots))).filter(
    (item) => item.kind === kind && item.level === level,
  );
  if (!store) throw new Error(`No ${kind} store at ${level} level`);
  return store;
};

describe("Antigravity agent assets", () => {
  test("lists user, repository, and built-in skills and marks the copy that wins", async () => {
    const { home, repo, config, port, roots } = await setup();
    const builtIn = join(home, ".gemini", "antigravity-cli", "builtin", "skills");
    await skill(join(repo, ".agents", "skills"), "lint", "repo");
    await skill(join(config, "skills"), "lint", "user");
    await skill(join(config, "skills"), "fmt", "user");
    await skill(builtIn, "lint", "built-in");
    await skill(builtIn, "fmt", "built-in");
    await skill(builtIn, "guide", "built-in");

    const records = await run(port.list(roots));

    expect(active(records, "lint")).toMatchObject({ description: "repo", level: "repository" });
    expect(active(records, "lint").readers).toEqual(["codex", "opencode", "antigravity"]);
    expect(active(records, "fmt")).toMatchObject({ description: "user", level: "user" });
    expect(active(records, "guide")).toMatchObject({
      source: "bundled",
      level: null,
      actions: { edit: false, delete: false, toggle: false },
    });
    expect(copies(records, "lint")).toHaveLength(3);
    expect(active(records, "fmt").actions).toMatchObject({ edit: true, toggle: false });
  });

  test("reads skills.json folders through their filters and ranks them", async () => {
    const { home, repo, config, port, roots } = await setup();
    await write(
      join(config, "skills.json"),
      JSON.stringify({
        entries: [
          { path: join(home, ".agents", "skills"), exclude: ["sync.*"] },
          { path: "~/.codex/skills", include_only: ["simplify"] },
        ],
      }),
    );
    await write(
      join(repo, ".agents", "skills.json"),
      JSON.stringify({ entries: [{ path: "shared/skills" }] }),
    );
    await skill(join(home, ".agents", "skills"), "alpha", "agents");
    await skill(join(home, ".agents", "skills"), "synced");
    await skill(join(home, ".codex", "skills"), "simplify");
    await skill(join(home, ".codex", "skills"), "other");
    await skill(join(config, "skills"), "alpha", "gemini");
    await skill(join(config, "skills"), "beta", "gemini");
    await skill(join(repo, "shared", "skills"), "beta", "workspace entry");

    const records = await run(port.list(roots));

    expect(records.map((record) => record.name).sort()).toEqual([
      "alpha",
      "alpha",
      "beta",
      "beta",
      "simplify",
    ]);
    expect(active(records, "alpha")).toMatchObject({ description: "gemini" });
    expect(active(records, "beta")).toMatchObject({
      description: "workspace entry",
      level: "repository",
    });
    const shared = copies(records, "alpha").find((record) => !record.active);
    expect(shared?.readers).toEqual(["codex", "opencode", "antigravity"]);
    expect(active(records, "simplify").readers).toEqual(["codex", "antigravity"]);
  });

  test("fails with the file to fix when skills.json does not parse", async () => {
    const { config, port, roots } = await setup();
    await write(join(config, "skills.json"), '{ "entries": [{ "path": 3 }] }');

    const exit = await Effect.runPromiseExit(port.list(roots));

    expect(exit._tag).toBe("Failure");
    expect(JSON.stringify(exit)).toContain("skills.json and reload the agent assets");
  });

  test("lists subagent files and folders, and the workspace copy wins", async () => {
    const { repo, config, port, roots } = await setup();
    const agent = (description: string, name = "rev") =>
      `---\nname: ${name}\ndescription: ${description}\nmodel: fast\n---\nReview it.\n`;
    await write(join(config, "agents", "rev.md"), agent("user"));
    await write(join(repo, ".agents", "agents", "rev.md"), agent("repo"));
    await write(join(config, "agents", "planner", "agent.md"), agent("folder", "planner"));

    const records = await run(port.list(roots));

    expect(active(records, "rev")).toMatchObject({ description: "repo", level: "repository" });
    expect(active(records, "planner")).toMatchObject({
      path: join(config, "agents", "planner", "agent.md"),
      actions: { edit: true, toggle: false },
    });
    expect(active(records, "planner").content).toMatchObject({
      instructions: "Review it.\n",
      model: { model: "fast", effort: null },
      native: { format: "yaml", text: "" },
    });
  });

  test("shows a subagent with disabled: true as off", async () => {
    const { config, port, roots } = await setup();
    await write(
      join(config, "agents", "rev.md"),
      "---\nname: rev\ndescription: Off\ndisabled: true\n---\nReview it.\n",
    );

    expect(active(await run(port.list(roots)), "rev")).toMatchObject({
      enabled: false,
      actions: { toggle: false },
    });
  });

  test("turns an MCP server off and on with disabled and keeps the other bytes", async () => {
    const { config, port, roots } = await setup();
    const file = join(config, "mcp_config.json");
    const original =
      '{\n  "mcpServers": {\n    "docs": {\n      "serverUrl": "https://docs.example/mcp",\n      "timeoutSeconds": 30\n    },\n    "other": { "command": "other" }\n  }\n}\n';
    await write(file, original);

    const records = await run(port.list(roots));
    const docs = active(records, "docs");
    expect(docs).toMatchObject({ enabled: true, level: "user", actions: { toggle: true } });
    expect(docs.content).toMatchObject({ transport: "remote", url: "https://docs.example/mcp" });

    await run(port.setEnabled(roots, docs, false));
    const off = await readFile(file, "utf8");
    expect(JSON.parse(off).mcpServers.docs.disabled).toBe(true);
    expect(off).toContain('"other": { "command": "other" }');
    const disabled = active(await run(port.list(roots)), "docs");
    expect(disabled.enabled).toBe(false);

    await run(port.setEnabled(roots, disabled, true));
    expect(await readFile(file, "utf8")).toBe(original);
    expect(await run(port.mcpConnections(roots))).toEqual([]);
    expect((await Effect.runPromiseExit(port.startMcpSignIn(roots, "docs")))._tag).toBe("Failure");
  });

  test("creates, edits, and deletes a skill, a subagent, and an MCP server", async () => {
    const { repo, config, port, roots } = await setup();
    const skillDraft: ResolvedAgentAssetDraft = {
      kind: "skill",
      name: "lint",
      description: "Lint",
      instructions: "Lint it.\n",
      invocation: "user_only",
    };
    const skills = await newStore(port, roots, "skill", "user");
    expect(skills.path).toBe(join(config, "skills"));
    await run(
      skills.write({ previous: null, draft: skillDraft, nativeText: "", options: {}, model: null }),
    );

    const agents = await newStore(port, roots, "subagent", "repository");
    const agentDraft: ResolvedAgentAssetDraft = {
      kind: "subagent",
      name: "rev",
      description: "Lint",
      instructions: "Lint it.\n",
    };
    await run(
      agents.write({
        previous: null,
        draft: agentDraft,
        nativeText: "",
        options: {},
        model: { model: "flash", effort: null },
      }),
    );
    expect(await readFile(join(config, "skills", "lint", "SKILL.md"), "utf8")).toContain(
      "disable-model-invocation: true\n",
    );
    expect(await readFile(join(repo, ".agents", "agents", "rev.md"), "utf8")).toContain(
      "name: rev\ndescription: Lint\nmodel: flash\n",
    );

    expect(
      (await run(port.stores(roots))).filter(
        (store) => store.kind === "mcp_server" && store.level === "repository",
      ),
    ).toEqual([]);
    const servers = await newStore(port, roots, "mcp_server", "user");
    const serverDraft: ResolvedAgentAssetDraft = {
      kind: "mcp_server",
      name: "docs",
      transport: "remote",
      command: "",
      args: [],
      env: [],
      url: "https://docs.example/mcp",
      headers: [{ key: "Authorization", value: "Bearer secret" }],
    };
    await run(
      servers.write({
        previous: null,
        draft: serverDraft,
        nativeText: "{}",
        options: {},
        model: null,
      }),
    );
    expect(JSON.parse(await readFile(join(config, "mcp_config.json"), "utf8"))).toEqual({
      mcpServers: {
        docs: { url: "https://docs.example/mcp", headers: { Authorization: "Bearer secret" } },
      },
    });

    const created = await run(port.list(roots));
    const edits: Array<[ResolvedAgentAssetDraft, string]> = [
      [{ ...skillDraft, description: "Edited" }, ""],
      [{ ...agentDraft, description: "Edited" }, ""],
      [serverDraft, '{ "timeoutSeconds": 5 }'],
    ];
    for (const [draft, nativeText] of edits) {
      const record = fileRecord(active(created, draft.name));
      await run(
        record.store.write({ previous: record.entry, draft, nativeText, options: {}, model: null }),
      );
    }
    const edited = await run(port.list(roots));
    expect(active(edited, "lint").description).toBe("Edited");
    expect(active(edited, "rev").description).toBe("Edited");
    expect(active(edited, "docs").content).toMatchObject({
      native: { text: "", options: { timeoutSeconds: 5 } },
    });

    for (const record of edited) {
      if (record.origin === "file") await run(record.store.remove(record.entry));
    }
    expect(await run(port.list(roots))).toEqual([]);
  });

  test("lists plugin skills and prefixed MCP servers as read-only, off with their plugin", async () => {
    const { config, port, roots } = await setup();
    const plugin = join(config, "plugins", "kit");
    await write(join(plugin, "plugin.json"), '{ "name": "kit" }');
    await skill(join(plugin, "skills"), "guide");
    await write(join(plugin, "mcp_config.json"), '{ "mcpServers": { "web": { "command": "w" } } }');
    await write(join(config, "config.json"), '{ "plugins": { "kit": { "enabled": false } } }');

    const records = await run(port.list(roots));

    for (const name of ["guide", "kit_web"]) {
      expect(active(records, name)).toMatchObject({
        source: "plugin",
        sourceLabel: "kit",
        enabled: false,
        actions: { edit: false, toggle: false },
      });
    }
    expect(await run(port.list(roots, { filesOnly: true }))).toEqual([]);
  });

  test("checks names with the Antigravity rules", () => {
    const { validateName } = createAntigravityAgentAssetAdapter({
      readEnv: Effect.sync(() => ({})),
    });
    expect(validateName("skill", "lint-2")).toBeNull();
    expect(validateName("subagent", "Reviewer")).toBe(
      "Subagent names use lowercase letters, digits, and hyphens, up to 64 characters.",
    );
    expect(validateName("mcp_server", "My_Server")).toBeNull();
  });
});
