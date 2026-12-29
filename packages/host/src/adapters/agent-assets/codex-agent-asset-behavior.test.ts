import { afterEach, describe, expect, test } from "bun:test";
import { parse } from "@decimalturn/toml-patch";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  CodexMcpNotification,
  CodexMcpNotificationListener,
} from "@openducktor/adapters-codex-app-server";
import type { CodexAppServerMcpServerStatus } from "@openducktor/contracts";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import type { AgentAssetRecord, AgentAssetRoots } from "../../ports/runtime-agent-asset-port";
import { type CodexAssetController, createCodexAgentAssets } from "./codex-agent-asset-behavior";

const temporaryFolders: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryFolders.splice(0).map((path) => rm(path, { recursive: true })));
});

const setup = async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "odt-codex-assets-")));
  temporaryFolders.push(root);
  const home = join(root, "home");
  const repo = join(root, "repo");
  await mkdir(join(home, ".codex"), { recursive: true });
  await mkdir(repo, { recursive: true });
  return { home, repo, roots: { homeDir: home, repoRoot: repo } satisfies AgentAssetRoots };
};

const write = async (path: string, text: string) => {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, text);
};

type FakeState = {
  statuses: CodexAppServerMcpServerStatus[][];
  listener: CodexMcpNotificationListener | null;
  threads: string[];
  released: string[];
  reloads: number;
  logins: Array<{ name: string; threadId: string | null }>;
};

const createFakeController = (state: FakeState): CodexAssetController => ({
  listAssetSkills: async () => ({ data: [] }),
  startAssetThread: async (_runtimeId, cwd) => {
    state.threads.push(cwd);
    return `thread-${state.threads.length}`;
  },
  releaseAssetThread: async (_runtimeId, threadId) => {
    state.released.push(threadId);
  },
  listMcpServerStatuses: async () => state.statuses.shift() ?? [],
  readConfigLayers: async () => [],
  startMcpOauthLogin: async (_runtimeId, params) => {
    state.logins.push({ name: params.name, threadId: params.threadId });
    return { authorizationUrl: "https://auth.example/start", loginId: "login-1" };
  },
  subscribeMcpNotifications: async (_runtimeId, listener) => {
    state.listener = listener;
    return () => {
      if (state.listener === listener) state.listener = null;
    };
  },
  requestSkillCatalogReload: () => {
    state.reloads += 1;
  },
});

const newState = (): FakeState => ({
  statuses: [],
  listener: null,
  threads: [],
  released: [],
  reloads: 0,
  logins: [],
});

const runtimeEnv = (home: string) => ({
  CODEX_HOME: join(home, ".codex"),
  CLAUDE_CONFIG_DIR: join(home, ".claude"),
  OPENCODE_CONFIG_DIR: join(home, ".config", "opencode"),
});

const createPort = (home: string, state: FakeState) =>
  createCodexAgentAssets({
    controller: createFakeController(state),
    runtimeId: "codex-1",
    readEnv: () => runtimeEnv(home),
  });

const find = (records: ReadonlyArray<AgentAssetRecord>, name: string) => {
  const record = records.find((candidate) => candidate.name === name);
  if (!record) throw new Error(`Missing record ${name}`);
  return record;
};

const status = (
  name: string,
  runtimeStatus: CodexAppServerMcpServerStatus["runtimeStatus"],
): CodexAppServerMcpServerStatus => ({ name, runtimeStatus });

describe("Codex agent assets", () => {
  test("turns an MCP server off and on in its own entry and keeps the rest of the file", async () => {
    const { home, roots } = await setup();
    const config = join(home, ".codex", "config.toml");
    await write(
      config,
      '# my settings\nmodel = "gpt"\n\n[mcp_servers.docs]\nurl = "https://docs.example/mcp"\n\n[mcp_servers.other]\ncommand = "other"\n',
    );
    const port = createPort(home, newState());

    const before = await Effect.runPromise(port.list(roots));
    expect(find(before, "docs")).toMatchObject({ enabled: true, actions: { toggle: true } });
    await Effect.runPromise(port.setEnabled(roots, find(before, "docs"), false));

    const disabledText = await readFile(config, "utf8");
    expect(disabledText).toContain("# my settings");
    expect(disabledText).toContain('command = "other"');
    const disabled = await Effect.runPromise(port.list(roots));
    expect(find(disabled, "docs").enabled).toBe(false);

    await Effect.runPromise(port.setEnabled(roots, find(disabled, "docs"), true));
    expect(await readFile(config, "utf8")).not.toContain("enabled");
    expect(find(await Effect.runPromise(port.list(roots)), "docs").enabled).toBe(true);
  });

  test("turns a user skill off through the skill config of the user config file", async () => {
    const { home, roots } = await setup();
    const skill = join(home, ".agents", "skills", "review", "SKILL.md");
    await write(skill, "---\nname: review\ndescription: Reviews code\n---\nReview it.\n");
    const state = newState();
    const port = createPort(home, state);

    const records = await Effect.runPromise(port.list(roots));
    expect(find(records, "review")).toMatchObject({
      level: "user",
      readers: ["codex", "opencode"],
      enabled: true,
      actions: { toggle: true },
    });

    await Effect.runPromise(port.setEnabled(roots, find(records, "review"), false));
    const config = parse(await readFile(join(home, ".codex", "config.toml"), "utf8"));
    expect(config).toEqual({ skills: { config: [{ path: skill, enabled: false }] } });
    expect(find(await Effect.runPromise(port.list(roots)), "review").enabled).toBe(false);
    expect(state.reloads).toBe(0);
    port.assetsChanged("subagent");
    expect(state.reloads).toBe(0);
    port.assetsChanged("skill");
    expect(state.reloads).toBe(1);

    await Effect.runPromise(
      port.setEnabled(roots, find(await Effect.runPromise(port.list(roots)), "review"), true),
    );
    expect(await readFile(join(home, ".codex", "config.toml"), "utf8")).not.toContain(skill);
    expect(find(await Effect.runPromise(port.list(roots)), "review").enabled).toBe(true);
  });

  test("turns a skill in a linked folder off and on again", async () => {
    const { home, roots } = await setup();
    const folder = join(home, "dotfiles", "lint");
    await write(join(folder, "SKILL.md"), "---\nname: lint\n---\nLint.\n");
    await mkdir(join(home, ".agents", "skills"), { recursive: true });
    await symlink(folder, join(home, ".agents", "skills", "lint"), "junction");
    const port = createPort(home, newState());
    const readSkill = async () => find(await Effect.runPromise(port.list(roots)), "lint");

    expect((await readSkill()).enabled).toBe(true);
    await Effect.runPromise(port.setEnabled(roots, await readSkill(), false));
    expect((await readSkill()).enabled).toBe(false);
    await Effect.runPromise(port.setEnabled(roots, await readSkill(), true));
    expect((await readSkill()).enabled).toBe(true);
  });

  test("turns on a skill whose config entry uses another link to its folder", async () => {
    const { home, roots } = await setup();
    const folder = join(home, "dotfiles", "lint");
    await write(join(folder, "SKILL.md"), "---\nname: lint\n---\nLint.\n");
    await mkdir(join(home, ".agents", "skills"), { recursive: true });
    await symlink(folder, join(home, ".agents", "skills", "lint"), "junction");
    const otherLink = join(home, "lint-link");
    await symlink(folder, otherLink, "junction");
    await write(
      join(home, ".codex", "config.toml"),
      `[[skills.config]]\npath = ${JSON.stringify(join(otherLink, "SKILL.md"))}\nenabled = false\n`,
    );
    const port = createPort(home, newState());
    const readSkill = async () => find(await Effect.runPromise(port.list(roots)), "lint");

    expect((await readSkill()).enabled).toBe(false);
    await Effect.runPromise(port.setEnabled(roots, await readSkill(), true));
    expect((await readSkill()).enabled).toBe(true);
  });

  test("offers no toggle for a repository skill or a subagent", async () => {
    const { home, repo, roots } = await setup();
    await write(
      join(repo, ".codex", "skills", "lint", "SKILL.md"),
      "---\nname: lint\n---\nLint.\n",
    );
    await write(
      join(home, ".codex", "agents", "reviewer.toml"),
      'name = "reviewer"\ndescription = "Reviews"\ndeveloper_instructions = "Review."\n',
    );
    const records = await Effect.runPromise(createPort(home, newState()).list(roots));

    expect(find(records, "lint").actions).toMatchObject({
      toggle: false,
      toggleReason: "Codex has no setting to turn off a repository skill.",
    });
    expect(find(records, "reviewer").actions).toMatchObject({
      toggle: false,
      toggleReason: "Codex has no setting to turn off a subagent.",
    });
  });

  test("keeps the user MCP server active when an untrusted project has the same name", async () => {
    const { home, repo, roots } = await setup();
    await write(join(repo, ".codex", "config.toml"), '[mcp_servers.docs]\ncommand = "repo"\n');
    await write(join(home, ".codex", "config.toml"), '[mcp_servers.docs]\ncommand = "user"\n');
    const records = await Effect.runPromise(createPort(home, newState()).list(roots));
    const docs = records.filter((record) => record.name === "docs");

    expect(docs.map(({ level, active, enabled }) => ({ level, active, enabled }))).toEqual(
      expect.arrayContaining([
        { level: "user", active: true, enabled: true },
        { level: "repository", active: false, enabled: false },
      ]),
    );
  });

  test("marks repository MCP servers of an untrusted project as off with the Codex reason", async () => {
    const { home, repo, roots } = await setup();
    await write(join(repo, ".codex", "config.toml"), '[mcp_servers.local]\ncommand = "local"\n');
    const port = createPort(home, newState());

    const untrusted = find(await Effect.runPromise(port.list(roots)), "local");
    expect(untrusted.enabled).toBe(false);
    expect(untrusted.stateReason).toContain(`add ${repo} as a trusted project`);

    await write(
      join(home, ".codex", "config.toml"),
      // A literal key keeps the backslashes of a Windows path.
      `[projects.'${repo}']\ntrust_level = "trusted"\n`,
    );
    const trusted = find(await Effect.runPromise(port.list(roots)), "local");
    expect(trusted).toMatchObject({ enabled: true, stateReason: null, active: true });
  });

  test("marks the repository definition of a trusted project active when both levels define one name", async () => {
    const { home, repo, roots } = await setup();
    await write(
      join(home, ".codex", "config.toml"),
      // A literal key keeps the backslashes of a Windows path.
      `[mcp_servers.docs]\ncommand = "user"\n\n[projects.'${repo}']\ntrust_level = "trusted"\n`,
    );
    await write(join(repo, ".codex", "config.toml"), '[mcp_servers.docs]\ncommand = "repo"\n');
    const records = (await Effect.runPromise(createPort(home, newState()).list(roots))).filter(
      (record) => record.name === "docs",
    );

    expect(records.map((record) => [record.level, record.active])).toEqual([
      ["user", false],
      ["repository", true],
    ]);
  });

  test("lists plugin and system skills and plugin MCP servers as read-only", async () => {
    const { home, roots } = await setup();
    const state = newState();
    state.statuses = [[{ name: "figma", runtimeStatus: "connected", pluginId: "design@1" }]];
    const port = createCodexAgentAssets({
      controller: {
        ...createFakeController(state),
        listAssetSkills: async () => ({
          data: [
            {
              cwd: roots.repoRoot,
              errors: [],
              skills: [
                {
                  name: "imagegen",
                  description: "Makes images",
                  path: "/codex/skills/.system/imagegen/SKILL.md",
                  scope: "system",
                  enabled: true,
                  pluginId: null,
                },
                {
                  name: "design",
                  description: "Designs",
                  path: "/plugins/design/SKILL.md",
                  scope: "user",
                  enabled: false,
                  pluginId: "design@1",
                },
              ],
            },
          ],
        }),
      },
      runtimeId: "codex-1",
      readEnv: () => runtimeEnv(home),
    });

    const records = await Effect.runPromise(port.list(roots));
    expect(find(records, "imagegen")).toMatchObject({
      source: "bundled",
      content: null,
      actions: { edit: false, delete: false, toggle: true },
    });
    expect(find(records, "design")).toMatchObject({
      source: "plugin",
      sourceLabel: "design@1",
      enabled: false,
    });
    expect(find(records, "figma")).toMatchObject({
      kind: "mcp_server",
      source: "plugin",
      actions: { toggle: false },
    });
  });

  test("waits for starting MCP servers, then reads their states once more", async () => {
    const { home, repo, roots } = await setup();
    const state = newState();
    state.statuses = [
      [
        status("docs", "starting"),
        status("auth", "authenticationRequired"),
        status("openducktor", "connected"),
      ],
      [status("docs", "connected"), status("auth", "authenticationRequired")],
    ];
    const port = createPort(home, state);

    const reading = Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(port.mcpConnections(roots));
        yield* Effect.yieldNow;
        while (!state.listener) yield* Effect.sleep(1);
        const notification: CodexMcpNotification = {
          method: "mcpServer/startupStatus/updated",
          params: { threadId: "thread-1", name: "docs", status: "ready", error: null },
        };
        state.listener.onNotification(notification);
        return yield* Fiber.join(fiber);
      }),
    );
    const connections = await reading;

    expect(state.threads).toEqual([repo]);
    expect(state.released).toEqual(["thread-1"]);
    expect(connections).toEqual([
      { name: "docs", state: "connected", error: null, signIn: null },
      { name: "auth", state: "needs_sign_in", error: null, signIn: { via: "runtime" } },
    ]);
  });

  test("returns connecting for a server that is still starting at the deadline", async () => {
    const { home, roots } = await setup();
    const state = newState();
    state.statuses = [[status("slow", "starting")], [status("slow", "starting")]];
    const port = createPort(home, state);

    const connections = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(port.mcpConnections(roots));
        while (!state.listener) yield* Effect.yieldNow;
        yield* TestClock.adjust("10 seconds");
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );

    expect(connections).toEqual([{ name: "slow", state: "connecting", error: null, signIn: null }]);
    expect(state.released).toEqual(["thread-1"]);
  });

  test("reads a server that Codex did not start for the thread once, as not started", async () => {
    const { home, roots } = await setup();
    const state = newState();
    state.statuses = [[status("lazy", "notStarted")]];
    const port = createPort(home, state);

    const connections = await Effect.runPromise(port.mcpConnections(roots));

    expect(connections).toEqual([
      { name: "lazy", state: "not_started", error: null, signIn: null },
    ]);
    expect(state.released).toEqual(["thread-1"]);
  });

  test("settles a sign-in on the matching completion notice and releases its thread", async () => {
    const { home, repo, roots } = await setup();
    const state = newState();
    const port = createPort(home, state);

    const start = await Effect.runPromise(port.startMcpSignIn(roots, "docs"));
    expect(start.authorizationUrl).toBe("https://auth.example/start");
    expect(state.threads).toEqual([repo]);
    expect(state.logins).toEqual([{ name: "docs", threadId: "thread-1" }]);

    const completion = Effect.runPromise(start.completion);
    state.listener?.onNotification({
      method: "mcpServer/oauthLogin/completed",
      params: { name: "other", threadId: null, success: true },
    });
    state.listener?.onNotification({
      method: "mcpServer/oauthLogin/completed",
      params: {
        name: "docs",
        threadId: "thread-1",
        loginId: "login-1",
        success: false,
        error: "Denied",
      },
    });

    expect(await completion).toEqual({
      outcome: "failed",
      message: "Denied",
    });
    expect(state.released).toEqual(["thread-1"]);
    expect(state.listener).toBeNull();
  });

  test("fails a sign-in when the runtime stops", async () => {
    const { home } = await setup();
    const state = newState();
    const port = createPort(home, state);

    const start = await Effect.runPromise(
      port.startMcpSignIn({ homeDir: home, repoRoot: null }, "docs"),
    );
    expect(state.logins).toEqual([{ name: "docs", threadId: null }]);
    const completion = Effect.runPromise(start.completion);
    state.listener?.onRuntimeStopped();

    expect((await completion).outcome).toBe("failed");
  });

  test("releases the notice subscription when the sign-in cannot start", async () => {
    const { home } = await setup();
    const state = newState();
    const port = createCodexAgentAssets({
      controller: {
        ...createFakeController(state),
        startMcpOauthLogin: async () => {
          throw new Error("invalid_client");
        },
      },
      runtimeId: "codex-1",
      readEnv: () => runtimeEnv(home),
    });

    const failure = await Effect.runPromise(
      Effect.flip(port.startMcpSignIn({ homeDir: home, repoRoot: null }, "docs")),
    );

    expect(failure.message).toContain("invalid_client");
    expect(state.listener).toBeNull();
  });

  test("checks names with the Codex rules", () => {
    const port = createPort("/home", newState());
    expect(port.validateName("mcp_server", "docs_1")).toBeNull();
    expect(port.validateName("mcp_server", "docs.1")).not.toBeNull();
    expect(port.validateName("subagent", "code reviewer")).not.toBeNull();
    expect(port.validateName("skill", "Review")).not.toBeNull();
    expect(port.validateName("skill", "review-2")).toBeNull();
  });

  test("evaluates Codex project trust against sessionDirectory rather than repoRoot for worktrees", async () => {
    const { home, repo } = await setup();
    const worktree = join(repo, "..", "wt-1");
    await mkdir(worktree, { recursive: true });
    await write(
      join(home, ".codex", "config.toml"),
      // A literal key keeps the backslashes of a Windows path.
      `[projects.'${repo}']\ntrust_level = "trusted"\n`,
    );
    await write(
      join(worktree, ".codex", "config.toml"),
      `[mcp_servers.wtDocs]\nurl = "https://mcp.example/wt"\n`,
    );
    const port = createPort(home, newState());

    const untrustedResult = await Effect.runPromise(
      port.sessionMcpServers({
        roots: { homeDir: home, repoRoot: repo },
        sessionDirectory: worktree,
        catalog: false,
      }),
    );
    expect(untrustedResult.servers).toEqual([
      expect.objectContaining({
        option: expect.objectContaining({
          name: "wtDocs",
          defaultEnabled: false,
          lockedReason: expect.stringContaining(worktree),
        }),
      }),
    ]);

    await write(
      join(home, ".codex", "config.toml"),
      // A literal key keeps the backslashes of a Windows path.
      `[projects.'${worktree}']\ntrust_level = "trusted"\n`,
    );
    const trustedResult = await Effect.runPromise(
      port.sessionMcpServers({
        roots: { homeDir: home, repoRoot: repo },
        sessionDirectory: worktree,
        catalog: false,
      }),
    );
    expect(trustedResult.servers).toEqual([
      expect.objectContaining({
        option: expect.objectContaining({
          name: "wtDocs",
          defaultEnabled: true,
          lockedReason: null,
        }),
      }),
    ]);
  });
});
