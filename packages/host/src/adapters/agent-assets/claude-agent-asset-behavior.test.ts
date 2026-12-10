import { HostOperationError } from "../../effect/host-errors";
import { fileRecord } from "./test-support/file-record";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { Effect } from "effect";
import type { ClaudeAssetQueryFactory, ClaudeCliRunner } from "../claude/claude-agent-assets";
import { createClaudeAgentAssets } from "./claude-agent-asset-behavior";
import { loadAgentAssetLocations, resolveRuntimeAssetHomes } from "./agent-asset-locations";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(
    folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })),
  );
});

type NativeAssets = {
  skills?: Array<{ name: string; source: string; pluginName?: string; tokens: number }>;
  agents?: Array<{ agentType: string; source: string; tokens: number }>;
  mcp?: McpServerStatus[];
};

const queryFactory =
  (native: NativeAssets): ClaudeAssetQueryFactory =>
  () => ({
    close: () => {},
    initializationResult: async () => ({}),
    getContextUsage: async () => ({
      agents: native.agents ?? [],
      skills: {
        totalSkills: 0,
        includedSkills: 0,
        tokens: 0,
        skillFrontmatter: native.skills ?? [],
      },
    }),
    mcpServerStatus: async () => native.mcp ?? [],
  });

const setup = async (native: NativeAssets = {}, runCli?: ClaudeCliRunner) => {
  const home = await mkdtemp(join(tmpdir(), "odt-claude-assets-"));
  const repo = await mkdtemp(join(tmpdir(), "odt-claude-repo-"));
  folders.push(home, repo);
  const assets = createClaudeAgentAssets({
    runtime: { claudeExecutablePath: "claude", processEnv: {} },
    queryFactory: queryFactory(native),
    runCli,
  });
  return { home, repo, assets, roots: { homeDir: home, repoRoot: repo } };
};

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

describe("Claude agent assets", () => {
  test("a skill folder that links to the shared folder writes the setting of every runtime", async () => {
    const { home, assets, roots } = await setup();
    await mkdir(join(home, ".agents", "skills"), { recursive: true });
    await mkdir(join(home, ".claude"));
    await symlink(join(home, ".agents", "skills"), join(home, ".claude", "skills"));
    const [store] = (await run(assets.stores(roots))).filter(
      (item) => item.kind === "skill" && item.level === "user",
    );
    expect(store?.readers).toEqual(expect.arrayContaining(["claude", "codex", "opencode"]));

    await run(
      store!.write({
        previous: null,
        draft: {
          kind: "skill",
          name: "lint",
          description: "L",
          instructions: "Lint.\n",
          invocation: "user_only",
        },
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    expect(await readFile(join(home, ".agents", "skills", "lint", "SKILL.md"), "utf8")).toContain(
      "disable-model-invocation: true",
    );
    expect(
      await readFile(join(home, ".agents", "skills", "lint", "agents", "openai.yaml"), "utf8"),
    ).toContain("allow_implicit_invocation: false");
  });

  test("reads toggle state from every settings file and toggles at the definition level", async () => {
    const { home, repo, assets, roots } = await setup();
    await mkdir(join(home, ".claude", "skills", "lint"), { recursive: true });
    await writeFile(
      join(home, ".claude", "skills", "lint", "SKILL.md"),
      "---\nname: lint\ndescription: L\n---\nBody\n",
    );
    await mkdir(join(repo, ".claude"), { recursive: true });
    await writeFile(
      join(repo, ".mcp.json"),
      JSON.stringify({ mcpServers: { docs: { command: "x" } } }),
    );
    await writeFile(
      join(repo, ".claude", "settings.json"),
      JSON.stringify({ deniedMcpServers: [{ serverName: "docs" }] }),
    );

    const records = await run(assets.list(roots));
    const docs = records.find((record) => record.name === "docs")!;
    expect(docs).toMatchObject({ enabled: false, actions: { toggle: false } });
    expect(docs.actions.toggleReason).toContain(join(repo, ".claude", "settings.json"));

    const lint = records.find((record) => record.name === "lint")!;
    expect(lint).toMatchObject({
      enabled: true,
      actions: { toggle: true },
    });
    await run(assets.setEnabled(roots, lint, false));
    expect(JSON.parse(await readFile(join(home, ".claude", "settings.json"), "utf8"))).toEqual({
      skillOverrides: { lint: "off" },
    });
    const after = await run(assets.list(roots));
    expect(after.find((record) => record.name === "lint")?.enabled).toBe(false);
    await run(assets.setEnabled(roots, lint, true));
    expect(JSON.parse(await readFile(join(home, ".claude", "settings.json"), "utf8"))).toEqual({});
  });

  test("lists plugin and cloud assets as read-only and skips file sources", async () => {
    const { assets, roots } = await setup({
      skills: [
        { name: "pdf", source: "plugin", pluginName: "docs-kit", tokens: 1 },
        { name: "mine", source: "userSettings", tokens: 1 },
      ],
      agents: [{ agentType: "general-purpose", source: "built-in", tokens: 1 }],
      mcp: [{ name: "drive", status: "connected", source: "claudeai" }],
    });
    const records = await run(assets.list(roots));
    expect(
      records.map(({ name, source, sourceLabel, actions }) => ({
        name,
        source,
        sourceLabel,
        edit: actions.edit,
        toggle: actions.toggle,
      })),
    ).toEqual([
      { name: "pdf", source: "plugin", sourceLabel: "docs-kit", edit: false, toggle: true },
      { name: "general-purpose", source: "bundled", sourceLabel: null, edit: false, toggle: true },
      {
        name: "drive",
        source: "cloud_connector",
        sourceLabel: "claudeai",
        edit: false,
        toggle: false,
      },
    ]);
  });

  test("maps MCP connection states and gives CLI sign-in steps", async () => {
    const { assets, roots } = await setup({
      mcp: [
        { name: "a", status: "pending" },
        { name: "b", status: "needs-auth" },
        { name: "c", status: "failed", error: "boom" },
      ],
    });
    expect(await run(assets.mcpConnections(roots))).toEqual([
      { name: "a", state: "connecting", error: null, signIn: null },
      {
        name: "b",
        state: "needs_sign_in",
        error: null,
        signIn: {
          via: "cli",
          instructions: "Run `claude mcp login b` in a terminal in the repository folder.",
        },
      },
      { name: "c", state: "failed", error: "boom", signIn: null },
    ]);
    const signIn = await Effect.runPromiseExit(assets.startMcpSignIn(roots, "b"));
    expect(signIn._tag).toBe("Failure");
  });

  test("adds the old MCP entry again when the edited entry fails to add", async () => {
    const calls: string[][] = [];
    const runCli: ClaudeCliRunner = ({ args }) =>
      Effect.suspend(() => {
        calls.push(args);
        return args.includes("docs2")
          ? Effect.fail(new HostOperationError({ operation: "test", message: "rejected" }))
          : Effect.void;
      });
    const { home, assets, roots } = await setup({}, runCli);
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { docs: { command: "x", env: { TOKEN: "secret" } } } }),
    );
    const docs = (await run(assets.list(roots))).find((record) => record.name === "docs")!;
    const draft = {
      kind: "mcp_server" as const,
      name: "docs2",
      transport: "stdio" as const,
      command: "y",
      args: [],
      env: [],
      url: "",
      headers: [],
    };

    const exit = await Effect.runPromiseExit(
      fileRecord(docs).store.write({
        previous: fileRecord(docs).entry,
        draft,
        nativeText: "",
        options: {},
        model: null,
      }),
    );

    expect(exit._tag).toBe("Failure");
    expect(calls.at(-1)).toEqual([
      "mcp",
      "add-json",
      "docs",
      '{"command":"x","env":{"TOKEN":"secret"}}',
      "-s",
      "user",
    ]);
  });

  test("a deleted skill leaves no off state, so a new skill with its name starts on", async () => {
    const { home, assets, roots } = await setup();
    await mkdir(join(home, ".claude", "skills", "lint"), { recursive: true });
    await writeFile(
      join(home, ".claude", "skills", "lint", "SKILL.md"),
      "---\nname: lint\n---\nBody\n",
    );
    await writeFile(
      join(home, ".claude", "settings.json"),
      JSON.stringify({ skillOverrides: { lint: "off", other: "off" } }),
    );
    const lint = (await run(assets.list(roots))).find((record) => record.name === "lint")!;
    expect(lint.enabled).toBe(false);

    await run(fileRecord(lint).store.remove(fileRecord(lint).entry));

    expect(JSON.parse(await readFile(join(home, ".claude", "settings.json"), "utf8"))).toEqual({
      skillOverrides: { other: "off" },
    });
  });

  test("a deleted skill keeps the off state while a copy at another level has its name", async () => {
    const { home, repo, assets, roots } = await setup();
    for (const root of [home, repo]) {
      await mkdir(join(root, ".claude", "skills", "lint"), { recursive: true });
      await writeFile(
        join(root, ".claude", "skills", "lint", "SKILL.md"),
        "---\nname: lint\n---\n",
      );
    }
    await writeFile(
      join(home, ".claude", "settings.json"),
      JSON.stringify({ skillOverrides: { lint: "off" } }),
    );
    const [store] = (await run(assets.stores(roots))).filter(
      (item) => item.kind === "skill" && item.level === "user",
    );
    const [entry] = await run(store!.list());

    await run(store!.remove(entry!));

    expect(JSON.parse(await readFile(join(home, ".claude", "settings.json"), "utf8"))).toEqual({
      skillOverrides: { lint: "off" },
    });
  });

  test("a rename keeps the off state of the old name while a copy at another level has it", async () => {
    const { home, repo, assets, roots } = await setup();
    for (const root of [home, repo]) {
      await mkdir(join(root, ".claude", "skills", "lint"), { recursive: true });
      await writeFile(
        join(root, ".claude", "skills", "lint", "SKILL.md"),
        "---\nname: lint\n---\n",
      );
    }
    await writeFile(
      join(home, ".claude", "settings.json"),
      JSON.stringify({ skillOverrides: { lint: "off" } }),
    );
    const user = fileRecord(
      (await run(assets.list(roots))).find(
        (record) => record.name === "lint" && record.level === "user",
      ),
    );
    const write = user.store.write({
      previous: user.entry,
      draft: {
        kind: "skill",
        name: "lint-all",
        description: "L",
        instructions: "Lint.\n",
        invocation: "agent_and_user",
      },
      nativeText: "",
      options: {},
      model: null,
    });

    await run(assets.keepOffState(roots, user, "lint-all", write));

    expect(JSON.parse(await readFile(join(home, ".claude", "settings.json"), "utf8"))).toEqual({
      skillOverrides: { lint: "off", "lint-all": "off" },
    });
  });

  test("a deleted shared skill leaves no Claude off state when OpenCode lists the copy", async () => {
    const { home, roots } = await setup();
    await mkdir(join(home, ".claude", "skills", "lint"), { recursive: true });
    await writeFile(join(home, ".claude", "skills", "lint", "SKILL.md"), "---\nname: lint\n---\n");
    await writeFile(
      join(home, ".claude", "settings.json"),
      JSON.stringify({ skillOverrides: { lint: "off" } }),
    );
    const { stores } = await run(
      loadAgentAssetLocations({
        runtimeKind: "opencode",
        roots,
        homes: resolveRuntimeAssetHomes(home, {}),
        own: [],
      }),
    );
    const shared = stores.find((store) => store.path.endsWith(join(".claude", "skills")))!;
    const [entry] = await run(shared.list());

    await run(shared.remove(entry!));

    expect(JSON.parse(await readFile(join(home, ".claude", "settings.json"), "utf8"))).toEqual({});
  });

  test("edits a turned-off MCP server: Claude adds it, and it stays off", async () => {
    const calls: string[][] = [];
    let settingsPath = "";
    const runCli: ClaudeCliRunner = ({ args }) =>
      Effect.promise(() => readFile(settingsPath, "utf8")).pipe(
        Effect.flatMap((text) =>
          args[1] === "add-json" && text.includes(`"${args[2]}"`)
            ? Effect.fail(
                new HostOperationError({ operation: "claude", message: "blocked by policy" }),
              )
            : Effect.sync(() => {
                calls.push(args);
              }),
        ),
      );
    const { home, assets, roots } = await setup({}, runCli);
    settingsPath = join(home, ".claude", "settings.json");
    await mkdir(join(home, ".claude"), { recursive: true });
    await writeFile(
      settingsPath,
      JSON.stringify({ deniedMcpServers: [{ serverName: "other" }, { serverName: "docs" }] }),
    );
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { docs: { command: "x" } } }),
    );
    const docs = (await run(assets.list(roots))).find((record) => record.name === "docs")!;
    expect(docs.enabled).toBe(false);

    await run(
      fileRecord(docs).store.write({
        previous: fileRecord(docs).entry,
        draft: {
          kind: "mcp_server",
          name: "docs",
          transport: "stdio",
          command: "y",
          args: [],
          env: [],
          url: "",
          headers: [],
        },
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    expect(calls.map((args) => args[1])).toEqual(["remove", "add-json"]);
    expect(JSON.parse(await readFile(settingsPath, "utf8"))).toEqual({
      deniedMcpServers: [{ serverName: "other" }, { serverName: "docs" }],
    });
  });

  test("edits and renames a user MCP entry through the Claude CLI", async () => {
    const calls: string[][] = [];
    const runCli: ClaudeCliRunner = ({ args }) =>
      Effect.sync(() => {
        calls.push(args);
      });
    const { home, assets, roots } = await setup({}, runCli);
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { docs: { command: "x" } } }),
    );
    const docs = (await run(assets.list(roots))).find((record) => record.name === "docs")!;
    const draft = {
      kind: "mcp_server" as const,
      name: "docs",
      transport: "stdio" as const,
      command: "y",
      args: [],
      env: [],
      url: "",
      headers: [],
    };

    await run(
      fileRecord(docs).store.write({
        previous: fileRecord(docs).entry,
        draft,
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    await run(
      fileRecord(docs).store.write({
        previous: fileRecord(docs).entry,
        draft: { ...draft, name: "docs2" },
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    expect(calls).toEqual([
      ["mcp", "remove", "docs", "-s", "user"],
      ["mcp", "add-json", "docs", '{"command":"y","type":"stdio"}', "-s", "user"],
      ["mcp", "remove", "docs", "-s", "user"],
      ["mcp", "add-json", "docs2", '{"command":"y","type":"stdio"}', "-s", "user"],
    ]);
  });

  test("soft-disables standalone .mcp.json servers and clears legacy deniedMcpServers on enable", async () => {
    const { repo, assets, roots } = await setup({});
    await writeFile(
      join(repo, ".mcp.json"),
      JSON.stringify({
        mcpServers: { github: { type: "http", url: "https://mcp.example/github" } },
      }),
    );
    const github = (await run(assets.list(roots))).find(
      (item) => item.kind === "mcp_server" && item.name === "github",
    )!;
    await run(assets.setEnabled(roots, github, false));
    const localSettingsPath = join(repo, ".claude", "settings.local.json");
    expect(JSON.parse(await readFile(localSettingsPath, "utf8"))).toEqual({
      disabledMcpjsonServers: ["github"],
    });

    const options = await run(
      assets.sessionMcpServers({ roots, sessionDirectory: repo, catalog: false }),
    );
    const githubOpt = options.servers.find((entry) => entry.option.name === "github");
    expect(githubOpt?.option.defaultEnabled).toBe(false);
    expect(githubOpt?.option.lockedReason).toBeNull();
    expect(githubOpt?.definition).toEqual({ type: "http", url: "https://mcp.example/github" });

    await writeFile(
      localSettingsPath,
      JSON.stringify({
        disabledMcpjsonServers: ["github"],
        deniedMcpServers: [{ serverName: "github" }],
      }),
    );
    const githubLegacy = (await run(assets.list(roots))).find(
      (item) => item.kind === "mcp_server" && item.name === "github",
    )!;
    await run(assets.setEnabled(roots, githubLegacy, true));
    expect(JSON.parse(await readFile(localSettingsPath, "utf8"))).toEqual({});
  });

  test("locks deniedMcpServers and /mcp disabledMcpServers while reading worktree .mcp.json", async () => {
    const { home, repo, assets } = await setup({});
    const worktree = await mkdtemp(join(tmpdir(), "odt-claude-mcp-wt-"));
    folders.push(worktree);
    await mkdir(join(repo, ".claude"), { recursive: true });
    await writeFile(
      join(worktree, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          deniedOne: { type: "http", url: "https://mcp.example/denied" },
          slashDisabled: { type: "http", url: "https://mcp.example/slash" },
          wtOnly: { type: "http", url: "https://mcp.example/wt" },
        },
      }),
    );
    await writeFile(
      join(repo, ".claude", "settings.local.json"),
      JSON.stringify({ deniedMcpServers: [{ serverName: "deniedOne" }] }),
    );
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ projects: { [repo]: { disabledMcpServers: ["slashDisabled"] } } }),
    );

    const options = await run(
      assets.sessionMcpServers({
        roots: { homeDir: home, repoRoot: repo },
        sessionDirectory: worktree,
        catalog: false,
      }),
    );
    const byName = new Map(options.servers.map((entry) => [entry.option.name, entry]));
    expect(byName.get("deniedOne")?.option.lockedReason).toContain("deniedMcpServers");
    expect(byName.get("deniedOne")?.option.settingsAction).toBe("agent_assets");
    expect(byName.get("slashDisabled")?.option.lockedReason).toContain("/mcp");
    expect(byName.get("slashDisabled")?.option.settingsAction).toBeNull();
    expect(byName.get("wtOnly")?.option.lockedReason).toBeNull();
    expect(byName.get("wtOnly")?.option.defaultEnabled).toBe(true);
  });
});
