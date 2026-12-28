import { afterEach, describe, expect, test } from "bun:test";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  AgentAssetMcpSignInResult,
  AgentAssetModelChoice,
  AgentAssetOptions,
  AgentAssetSaveFile,
  AgentAssetSaveInput,
  RuntimeKind,
} from "@openducktor/contracts";
import { AGENT_ASSET_COMMAND_CONTRACTS } from "@openducktor/contracts";
import { Effect } from "effect";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { resolveRuntimeAssetHomes } from "../../adapters/agent-assets/agent-asset-locations";
import { locateAntigravityStores } from "../../adapters/agent-assets/antigravity-agent-asset-behavior";
import { locateClaudeStores } from "../../adapters/agent-assets/claude-agent-asset-behavior";
import { locateCodexStores } from "../../adapters/agent-assets/codex-agent-asset-behavior";
import { locateOpenCodeStores } from "../../adapters/agent-assets/opencode-agent-asset-behavior";
import {
  ANY_CASE,
  apiRecord,
  createRuntimeAgentAssetAdapter,
  NO_RUNTIME_TOGGLE,
  type RuntimeAssetBehavior,
} from "../../adapters/agent-assets/runtime-agent-asset-adapter";
import { HostResourceError } from "../../effect/host-errors";
import { type AgentAssetService, createAgentAssetService } from "./agent-asset-service";

const folders: string[] = [];
afterEach(async () => {
  offNames.clear();
  await Promise.all(
    folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })),
  );
});

const changes: string[] = [];
const configNames: string[] = [];

const configRecords = (runtimeKind: RuntimeKind) =>
  runtimeKind === "opencode"
    ? configNames.map((name) =>
        apiRecord({
          runtimeKind,
          kind: "skill",
          name,
          description: null,
          source: "other",
          sourceLabel: "opencode.jsonc",
          path: null,
          enabled: true,
          level: "user",
          toggleReason: NO_RUNTIME_TOGGLE,
        }),
      )
    : [];

/** The names that a test runtime keeps off in its settings, outside the definition files. */
const offNames = new Set<string>();

const behavior = (
  runtimeKind: RuntimeKind,
  signInCompletion: Effect.Effect<AgentAssetMcpSignInResult> = Effect.succeed({
    outcome: "completed",
  }),
): RuntimeAssetBehavior<null, unknown> => ({
  runtimeKind,
  // The own locations of each runtime. Claude saves without its CLI writer.
  locate: {
    claude: locateClaudeStores(undefined),
    codex: locateCodexStores,
    opencode: locateOpenCodeStores,
    antigravity: locateAntigravityStores,
  }[runtimeKind],
  nativeFields: { skill: [], subagent: [], mcp_server: [] },
  assetsChanged: (kind) => changes.push(`${runtimeKind}:${kind}`),
  readSettings: () => Effect.succeed(null),
  state: (_context, _store, entry) => ({
    enabled: !entry.disabledInEntry && !offNames.has(`${runtimeKind}:${entry.name}`),
    stateReason: null,
    toggle: runtimeKind === "codex",
    toggleReason: runtimeKind === "codex" ? null : "No toggle in this test.",
  }),
  rank: (_context, { level, origin }, storeOrder) =>
    origin === "api" ? (storeOrder ?? -1) : level === "repository" ? 2 : 1,
  extras: () => Effect.succeed(configRecords(runtimeKind)),
  setEnabled: (_context, record, enabled) =>
    Effect.sync(() => {
      if (enabled) offNames.delete(`${runtimeKind}:${record.name}`);
      else offNames.add(`${runtimeKind}:${record.name}`);
    }),
  mcpConnections: () =>
    Effect.succeed([
      { name: "openducktor", state: "connected", error: null, signIn: null },
      { name: "docs", state: "connected", error: null, signIn: null },
      {
        name: "failing",
        state: "failed",
        error: "HTTP 401: token s3cret-token was refused",
        signIn: null,
      },
    ]),
  startMcpSignIn: () =>
    Effect.succeed({
      authorizationUrl: "https://auth.example/start",
      completion: signInCompletion,
    }),
  nameRules: {
    mcp_server: ANY_CASE,
    skill: ANY_CASE,
    subagent: { pattern: /^[^.]+$/, rule: "have no dot" },
  },
});

const setup = async (
  options: {
    tracked?: string[];
    ready?: RuntimeKind[];
    signInCompletion?: Effect.Effect<AgentAssetMcpSignInResult>;
  } = {},
) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "odt-assets-home-")));
  const repo = await realpath(await mkdtemp(join(tmpdir(), "odt-assets-repo-")));
  folders.push(home, repo);
  const homes = resolveRuntimeAssetHomes(home, {});
  const adapter = (kind: RuntimeKind) =>
    createRuntimeAgentAssetAdapter({
      behavior: behavior(kind, options.signInCompletion),
      env: () => ({}),
    });
  const ready = new Set(options.ready ?? ["claude", "codex", "opencode"]);
  const service = createAgentAssetService({
    runtimeRegistry: {
      requireReady: (kind) =>
        ready.has(kind)
          ? Effect.succeed({ kind })
          : Effect.fail(
              new HostResourceError({ resource: "runtime", message: `${kind} is not ready` }),
            ),
    },
    adapterRegistry: {
      // As the live adapter registry does, it finds a runtime only by its profile.
      resolveForScope: ({ runtimeKind, runtimeProfileId }) =>
        runtimeProfileId === runtimeKind
          ? Effect.succeed({ agentAssets: adapter(runtimeKind) })
          : Effect.fail(
              new HostResourceError({
                resource: "agent_session_live_adapter",
                message: `The ${runtimeKind} runtime profile '${runtimeProfileId}' is not running.`,
              }),
            ),
    },
    settings: {
      getLocalRepoConfig: ({ workspaceId }) =>
        Effect.succeed({
          workspaceId,
          checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: repo } }],
        }),
    },
    git: {
      listTrackedPaths: (repoPath, paths) =>
        Effect.succeed(
          paths.filter((path) => options.tracked?.some((file) => join(repoPath, file) === path)),
        ),
      canonicalizePath: (path) => Effect.succeed(path),
      readCheckout: (path) =>
        Effect.succeed({
          root: path,
          commonDirectory: join(repo, ".git"),
        }),
      isRegisteredWorktree: () => Effect.succeed(false),
    },
    homeDirectory: () => home,
    runInBackground: (effect) => Effect.runFork(effect),
  });
  const workspace = { workspaceId: "repo" };
  return { home, repo, homes, service, workspace };
};

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const listInput = (runtimeKind: RuntimeKind) => ({
  runnerId: TEST_RUNNER_ID,
  workspace: { workspaceId: "repo" },
  runtimeKind,
});

/** A save target of one runtime, as the tests write it. */
type SaveTarget = {
  readonly runtimeKind: RuntimeKind;
  readonly nativeText: string;
  readonly options: AgentAssetOptions;
  readonly model: AgentAssetModelChoice | null;
  readonly update: { runtimeKind: RuntimeKind; id: string; revision: string } | null;
};
type TargetSaveInput = Omit<AgentAssetSaveInput, "files"> & { targets: SaveTarget[] };

/**
 * Saves per-runtime targets as the page does: the copies of one file form one file, and a new
 * copy joins an earlier new file that its runtime reads, or else gets the first location of its
 * runtime that no earlier new file reaches.
 */
const saveTargets = (service: AgentAssetService, { targets, ...input }: TargetSaveInput) =>
  Effect.gen(function* () {
    const files: AgentAssetSaveFile[] = [];
    const readers = new Map<AgentAssetSaveFile, ReadonlyArray<RuntimeKind>>();
    const paths = new Map<string, AgentAssetSaveFile>();
    for (const target of targets) {
      const { runtimeKind, nativeText, options, model, update } = target;
      if (update) {
        const definition = (yield* service.list({
          runnerId: TEST_RUNNER_ID,
          workspace: input.workspace,
          runtimeKind,
        })).definitions.find((item) => item.id === update.id);
        const known = definition?.path ? paths.get(definition.path) : undefined;
        if (known) {
          known.runtimes.push(runtimeKind);
          continue;
        }
        const file = { runtimes: [runtimeKind], target: { update }, nativeText, options, model };
        files.push(file);
        if (definition?.path) paths.set(definition.path, file);
        continue;
      }
      const shared = files.find((file) => readers.get(file)?.includes(runtimeKind));
      if (shared) {
        shared.runtimes.push(runtimeKind);
        continue;
      }
      const reached = [...readers.values()].flat();
      const listed = yield* Effect.result(
        service.list({ runnerId: TEST_RUNNER_ID, workspace: input.workspace, runtimeKind }),
      );
      const creatable = (listed._tag === "Success" ? listed.success.creatable : [])
        .filter((item) => item.kind === input.draft.kind && item.level === input.level)
        .find((item) => !item.readers.some((reader) => reached.includes(reader)));
      const file = {
        runtimes: [runtimeKind],
        target: { location: creatable?.location ?? "none" },
        nativeText,
        options,
        model,
      };
      files.push(file);
      readers.set(file, creatable?.readers ?? []);
    }
    return yield* service.save({ ...input, files });
  });

const checkSave = (service: AgentAssetService, input: TargetSaveInput) =>
  saveTargets(service, input).pipe(
    Effect.map((result) => ({
      issues:
        result.status === "rejected"
          ? result.issues
          : result.results.flatMap((item) =>
              item.outcome === "failed"
                ? [{ runtimeKind: null, field: "write", message: item.message }]
                : [],
            ),
    })),
  );

const skillSave = (
  workspace: { workspaceId: string } | null,
  overrides: Partial<TargetSaveInput> = {},
): TargetSaveInput => ({
  runnerId: TEST_RUNNER_ID,
  workspace,
  level: "user",
  draft: {
    kind: "skill",
    name: "review",
    description: "Reviews code",
    instructions: "Review.\n",
    invocation: "agent_and_user",
  },
  targets: (["claude", "codex", "opencode"] as const).map((runtimeKind) => ({
    runtimeKind,
    nativeText: "",
    options: {},
    model: null,
    update: null,
  })),
  ...overrides,
});

describe("agent asset service", () => {
  test("places a new user skill once for each runtime, with shared folders first", async () => {
    const { home, homes, service, workspace } = await setup();
    changes.length = 0;
    const result = await run(saveTargets(service, skillSave(workspace)));
    expect(result.status === "applied" ? result.results : result.issues).toEqual([
      {
        outcome: "saved",
        path: join(homes.claudeConfigDir, "skills", "review", "SKILL.md"),
        runtimeKinds: ["claude", "opencode"],
      },
      {
        outcome: "saved",
        path: join(homes.codexHome, "skills", "review", "SKILL.md"),
        runtimeKinds: ["codex"],
      },
    ]);
    expect(changes.sort()).toEqual(["claude:skill", "codex:skill", "opencode:skill"]);
    expect(await readFile(join(home, ".claude", "skills", "review", "SKILL.md"), "utf8")).toContain(
      "description: Reviews code",
    );

    const claude = await run(service.list(listInput("claude")));
    const opencode = await run(service.list(listInput("opencode")));
    const claudeSkill = claude.definitions.find((definition) => definition.name === "review");
    const openCodeSkills = opencode.definitions.filter(
      (definition) => definition.name === "review",
    );
    expect(claudeSkill).toMatchObject({
      readers: ["claude", "opencode"],
      active: true,
      level: "user",
    });
    expect(openCodeSkills.map((definition) => definition.id)).toEqual([claudeSkill?.id ?? ""]);
  });

  test("lists where each runtime can create a definition in the scope, with its format", async () => {
    const { service } = await setup();

    const claude = await run(service.list(listInput("claude")));
    const codex = await run(service.list(listInput("codex")));
    const userOnly = await run(
      service.list({ runnerId: TEST_RUNNER_ID, workspace: null, runtimeKind: "claude" }),
    );

    expect(claude.creatable).toContainEqual(
      expect.objectContaining({ kind: "mcp_server", level: "repository", nativeFormat: "json" }),
    );
    expect(claude.creatable).toContainEqual(
      expect.objectContaining({ kind: "skill", level: "user", nativeFormat: "yaml" }),
    );
    expect(codex.creatable).toContainEqual(
      expect.objectContaining({ kind: "subagent", level: "user", nativeFormat: "toml" }),
    );
    expect(userOnly.creatable.every((target) => target.level === "user")).toBe(true);
  });

  test("treats a linked skill folder and its target as one location", async () => {
    const { home, service, workspace } = await setup();
    await mkdir(join(home, ".agents", "skills"), { recursive: true });
    await mkdir(join(home, ".claude"), { recursive: true });
    await symlink(join(home, ".agents", "skills"), join(home, ".claude", "skills"));
    const locationOf = async (runtimeKind: "claude" | "codex") =>
      (await run(service.list(listInput(runtimeKind)))).creatable.find(
        (target) => target.kind === "skill" && target.level === "user",
      )?.location;

    expect(await locationOf("claude")).toBe(await locationOf("codex"));
    const result = await run(saveTargets(service, skillSave(workspace)));
    expect(result.status === "applied" ? result.results : result.issues).toEqual([
      {
        outcome: "saved",
        path: join(home, ".agents", "skills", "review", "SKILL.md"),
        runtimeKinds: ["claude", "codex", "opencode"],
      },
    ]);
  });

  test("reads and edits a linked config file and keeps the link", async () => {
    const { home, service, workspace } = await setup();
    const dotfiles = join(home, "dotfiles");
    await mkdir(dotfiles, { recursive: true });
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    await writeFile(join(dotfiles, "opencode.json"), '{ "mcp": { "servers": {} } }\n');
    await symlink(
      join(dotfiles, "opencode.json"),
      join(home, ".config", "opencode", "opencode.json"),
    );

    const result = await run(
      saveTargets(service, {
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "user",
        draft: {
          kind: "mcp_server",
          name: "docs",
          transport: "remote",
          command: "",
          args: [],
          env: [],
          url: "https://docs.example/mcp",
          headers: [],
        },
        targets: [
          { runtimeKind: "opencode", nativeText: "", options: {}, model: null, update: null },
        ],
      }),
    );
    expect(result.status).toBe("applied");
    expect((await lstat(join(home, ".config", "opencode", "opencode.json"))).isSymbolicLink()).toBe(
      true,
    );
    expect(await readFile(join(dotfiles, "opencode.json"), "utf8")).toContain("docs.example");
  });

  // Windows has no POSIX file modes.
  test.skipIf(process.platform === "win32")(
    "keeps the mode of a private config and creates new config files as private",
    async () => {
      const { home, service, workspace } = await setup();
      const save = (name: string) =>
        run(
          saveTargets(service, {
            runnerId: TEST_RUNNER_ID,
            workspace,
            level: "user",
            draft: {
              kind: "mcp_server",
              name,
              transport: "remote",
              command: "",
              args: [],
              env: [],
              url: "https://docs.example/mcp",
              headers: [],
            },
            targets: [
              { runtimeKind: "codex", nativeText: "", options: {}, model: null, update: null },
            ],
          }),
        );
      const config = join(home, ".codex", "config.toml");
      await save("first");
      expect((await stat(config)).mode & 0o777).toBe(0o600);
      await chmod(config, 0o640);
      await save("second");
      expect((await stat(config)).mode & 0o777).toBe(0o640);
    },
  );

  test("refuses a repository write that a link sends outside the repository", async () => {
    const { home, repo, service, workspace } = await setup();
    const outside = join(home, "elsewhere");
    await mkdir(outside, { recursive: true });
    await mkdir(join(repo, ".claude"), { recursive: true });
    await symlink(outside, join(repo, ".claude", "skills"));

    const checked = await run(
      checkSave(
        service,
        skillSave(workspace, {
          level: "repository",
          targets: [
            { runtimeKind: "claude", nativeText: "", options: {}, model: null, update: null },
          ],
        }),
      ),
    );
    expect(checked.issues.some((issue) => issue.message.includes("outside the repository"))).toBe(
      true,
    );
    expect(
      await stat(join(outside, "review")).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });

  test("keeps the Claude CLI exception to the Claude store", async () => {
    const { home, repo, service, workspace } = await setup();
    await writeFile(join(home, ".claude.json"), JSON.stringify({ mcpServers: {} }));
    await symlink(join(home, ".claude.json"), join(repo, "opencode.json"));
    const checked = await run(
      checkSave(service, {
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "repository",
        draft: {
          kind: "mcp_server",
          name: "docs",
          transport: "remote",
          command: "",
          args: [],
          env: [],
          url: "https://docs.example/mcp",
          headers: [],
        },
        targets: [
          { runtimeKind: "opencode", nativeText: "", options: {}, model: null, update: null },
        ],
      }),
    );
    expect(checked.issues.some((issue) => issue.message.includes("outside the repository"))).toBe(
      true,
    );
  });

  test("checks the definition file of a skill against the repository", async () => {
    const { home, repo, service, workspace } = await setup();
    await mkdir(join(repo, ".claude", "skills", "review"), { recursive: true });
    await writeFile(join(home, "outside.md"), "---\nname: review\ndescription: A\n---\nBody\n");
    await symlink(join(home, "outside.md"), join(repo, ".claude", "skills", "review", "SKILL.md"));
    const claude = (await run(service.list(listInput("claude")))).definitions;
    const review = claude.find((definition) => definition.name === "review")!;
    const checked = await run(
      checkSave(
        service,
        skillSave(workspace, {
          level: "repository",
          targets: [
            {
              runtimeKind: "claude",
              nativeText: "",
              options: {},
              model: null,
              update: { runtimeKind: "claude", id: review.id, revision: review.revision },
            },
          ],
        }),
      ),
    );
    expect(checked.issues.some((issue) => issue.message.includes("outside the repository"))).toBe(
      true,
    );
  });

  test("checks a linked skill definition before a rename moves it", async () => {
    const { home, repo, service, workspace } = await setup();
    await mkdir(join(repo, ".claude", "skills", "review"), { recursive: true });
    await writeFile(join(home, "outside.md"), "---\nname: review\ndescription: A\n---\nBody\n");
    await symlink(join(home, "outside.md"), join(repo, ".claude", "skills", "review", "SKILL.md"));
    const claude = (await run(service.list(listInput("claude")))).definitions;
    const review = claude.find((definition) => definition.name === "review")!;
    const checked = await run(
      checkSave(service, {
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "repository",
        draft: {
          kind: "skill",
          name: "renamed",
          description: "A",
          instructions: "Body\n",
          invocation: "agent_and_user",
        },
        targets: [
          {
            runtimeKind: "claude",
            nativeText: "",
            options: {},
            model: null,
            update: { runtimeKind: "claude", id: review.id, revision: review.revision },
          },
        ],
      }),
    );
    expect(checked.issues.some((issue) => issue.message.includes("outside the repository"))).toBe(
      true,
    );
  });

  test("allows a rename of a linked skill whose links stay in the repository", async () => {
    const { repo, service, workspace } = await setup();
    await mkdir(join(repo, "shared", "review"), { recursive: true });
    await mkdir(join(repo, "shared", "docs"), { recursive: true });
    await writeFile(
      join(repo, "shared", "docs", "review.md"),
      "---\nname: review\ndescription: A\n---\nBody\n",
    );
    await symlink("../docs/review.md", join(repo, "shared", "review", "SKILL.md"));
    await mkdir(join(repo, ".claude", "skills"), { recursive: true });
    await symlink(join(repo, "shared", "review"), join(repo, ".claude", "skills", "review"));
    const claude = (await run(service.list(listInput("claude")))).definitions;
    const review = claude.find((definition) => definition.name === "review")!;
    const checked = await run(
      checkSave(service, {
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "repository",
        draft: {
          kind: "skill",
          name: "renamed",
          description: "A",
          instructions: "Body\n",
          invocation: "agent_and_user",
        },
        targets: [
          {
            runtimeKind: "claude",
            nativeText: "",
            options: {},
            model: null,
            update: { runtimeKind: "claude", id: review.id, revision: review.revision },
          },
        ],
      }),
    );
    expect(checked.issues).toEqual([]);
  });

  test("edits a linked skill definition whose target exists", async () => {
    const { repo, service, workspace } = await setup();
    const folder = join(repo, ".claude", "skills", "review");
    await mkdir(folder, { recursive: true });
    await mkdir(join(repo, "docs"), { recursive: true });
    await writeFile(
      join(repo, "docs", "review.md"),
      "---\nname: review\ndescription: A\n---\nBody\n",
    );
    await symlink(join(repo, "docs", "review.md"), join(folder, "SKILL.md"));
    const claude = (await run(service.list(listInput("claude")))).definitions;
    const review = claude.find((definition) => definition.name === "review")!;
    const checked = await run(
      checkSave(service, {
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "repository",
        draft: {
          kind: "skill",
          name: "review",
          description: "B",
          instructions: "Body\n",
          invocation: "agent_and_user",
        },
        targets: [
          {
            runtimeKind: "claude",
            nativeText: "",
            options: {},
            model: null,
            update: { runtimeKind: "claude", id: review.id, revision: review.revision },
          },
        ],
      }),
    );
    expect(checked.issues).toEqual([]);
  });

  test("a rename keeps a copy off when the runtime keeps its off state outside the file", async () => {
    const { service, workspace } = await setup();
    await run(saveTargets(service, skillSave(workspace)));
    const codex = (await run(service.list(listInput("codex")))).definitions;
    const review = codex.find((definition) => definition.name === "review")!;
    await run(
      service.setEnabled({
        runnerId: TEST_RUNNER_ID,
        workspace,
        definition: { runtimeKind: "codex", id: review.id },
        enabled: false,
      }),
    );
    const off = (await run(service.list(listInput("codex")))).definitions;
    const current = off.find((definition) => definition.name === "review")!;
    expect(current.enabled).toBe(false);

    await run(
      saveTargets(
        service,
        skillSave(workspace, {
          draft: {
            kind: "skill",
            name: "code-review",
            description: "Reviews code",
            instructions: "Review.\n",
            invocation: "agent_and_user",
          },
          targets: [
            {
              runtimeKind: "codex",
              nativeText: "",
              options: {},
              model: null,
              update: { runtimeKind: "codex", id: current.id, revision: current.revision },
            },
          ],
        }),
      ),
    );

    const renamed = (await run(service.list(listInput("codex")))).definitions;
    expect(renamed.find((definition) => definition.name === "code-review")?.enabled).toBe(false);
    expect([...offNames]).toEqual(["codex:code-review"]);
  });

  test("refuses a rename onto a name that the runtime config already takes", async () => {
    const { home, service, workspace } = await setup();
    const skill = (folder: string, name: string) =>
      mkdir(join(folder, name), { recursive: true }).then(() =>
        writeFile(
          join(folder, name, "SKILL.md"),
          `---\nname: ${name}\ndescription: S\n---\nBody\n`,
        ),
      );
    await skill(join(home, ".agents", "skills"), "beta");
    const listed = async (runtimeKind: RuntimeKind) =>
      (await run(service.list(listInput(runtimeKind)))).definitions;
    const target = (runtimeKind: RuntimeKind, id: string, revision: string) => ({
      runtimeKind,
      nativeText: "",
      options: {},
      model: null,
      update: { runtimeKind, id, revision },
    });
    const check = (name: string, targets: TargetSaveInput["targets"]) =>
      run(
        checkSave(service, {
          runnerId: TEST_RUNNER_ID,
          workspace,
          level: "user",
          draft: {
            kind: "skill",
            name,
            description: "S",
            instructions: "Body\n",
            invocation: "agent_and_user",
          },
          targets,
        }),
      );
    configNames.push("gamma");
    try {
      const beta = (await listed("opencode")).find((item) => item.name === "beta")!;
      const renamed = await check("gamma", [target("opencode", beta.id, beta.revision)]);
      expect(renamed.issues.map((item) => item.field)).toContain("name");
    } finally {
      configNames.length = 0;
    }
  });

  test("checks every target before the first write", async () => {
    const { home, service, workspace } = await setup();
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { docs: { command: "a" } } }),
    );
    await mkdir(join(home, ".codex"), { recursive: true });
    await writeFile(
      join(home, ".codex", "config.toml"),
      '[mcp_servers.docs]\ncommand = "a"\n\n[mcp_servers.renamed]\ncommand = "b"\n',
    );
    const claude = (await run(service.list(listInput("claude")))).definitions;
    const codex = (await run(service.list(listInput("codex")))).definitions;
    const ref = (definitions: typeof claude, runtimeKind: "claude" | "codex") => {
      const docs = definitions.find((definition) => definition.name === "docs")!;
      return { runtimeKind, id: docs.id, revision: docs.revision };
    };
    const result = await run(
      saveTargets(service, {
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "user",
        draft: {
          kind: "mcp_server",
          name: "renamed",
          transport: "stdio",
          command: "a",
          args: [],
          env: [],
          url: "",
          headers: [],
        },
        targets: [
          {
            runtimeKind: "claude",
            nativeText: "",
            options: {},
            model: null,
            update: ref(claude, "claude"),
          },
          {
            runtimeKind: "codex",
            nativeText: "",
            options: {},
            model: null,
            update: ref(codex, "codex"),
          },
        ],
      }),
    );
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.issues.map((issue) => [issue.runtimeKind, issue.field])).toEqual([
        ["codex", "name"],
      ]);
    }
    expect(
      JSON.parse(await readFile(join(home, ".claude.json"), "utf8")).mcpServers,
    ).toHaveProperty("docs");
  });

  test("reads every OpenCode config layer and edits inline agents in the file that owns them", async () => {
    const { repo, service, workspace } = await setup();
    await writeFile(
      join(repo, "opencode.json"),
      '{ "mcp": { "servers": { "base": { "type": "remote", "url": "https://a" } } } }',
    );
    await mkdir(join(repo, ".opencode"), { recursive: true });
    await writeFile(
      join(repo, ".opencode", "opencode.jsonc"),
      '{\n  // agents\n  "agents": { "helper": { "description": "Helps", "system": "Help." } },\n  "mcp": { "servers": { "extra": { "type": "remote", "url": "https://b" } } }\n}\n',
    );
    const listed = (await run(service.list(listInput("opencode")))).definitions;
    expect(listed.map((definition) => definition.name).sort()).toEqual(["base", "extra", "helper"]);
    const helper = listed.find((definition) => definition.name === "helper")!;
    expect(helper).toMatchObject({ kind: "subagent", actions: { edit: true } });

    const result = await run(
      saveTargets(service, {
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "repository",
        draft: {
          kind: "subagent",
          name: "helper",
          description: "Helps more",
          instructions: "Help.",
        },
        targets: [
          {
            runtimeKind: "opencode",
            nativeText: "",
            options: {},
            model: null,
            update: { runtimeKind: "opencode", id: helper.id, revision: helper.revision },
          },
        ],
      }),
    );
    expect(result.status).toBe("applied");
    if (result.status === "applied") {
      expect(result.results[0]).toMatchObject({ outcome: "saved", runtimeKinds: ["opencode"] });
    }
    const text = await readFile(join(repo, ".opencode", "opencode.jsonc"), "utf8");
    expect(text).toContain("// agents");
    expect(text).toContain("Helps more");
  });

  test("returns a list that the strict list contract accepts, without host data or secret values", async () => {
    const { home, service } = await setup();
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { docs: { command: "npx", env: { TOKEN: "s3cret-token" } } } }),
    );
    const listed = await run(service.list(listInput("claude")));

    const parsed = AGENT_ASSET_COMMAND_CONTRACTS.list.responseSchema.parse(listed);
    expect(
      parsed.definitions.find((definition) => definition.name === "docs")?.content,
    ).toMatchObject({ env: [{ key: "TOKEN" }] });
    expect(JSON.stringify(listed)).not.toContain("s3cret-token");
  });

  test("rejects invalid input and writes nothing", async () => {
    const { home, service, workspace } = await setup();
    const result = await run(
      saveTargets(service, {
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "user",
        draft: {
          kind: "mcp_server",
          name: "openducktor",
          transport: "remote",
          command: "",
          args: [],
          env: [],
          url: "not a url",
          headers: [],
        },
        targets: [{ runtimeKind: "codex", nativeText: "", options: {}, model: null, update: null }],
      }),
    );
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.issues.map((issue) => issue.field).sort()).toEqual(["name", "url"]);
    expect(
      await stat(join(home, ".codex", "config.toml")).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });

  test("masks secrets and keeps a value of the edited copy for a new copy", async () => {
    const { home, service, workspace } = await setup();
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { docs: { command: "npx", env: { TOKEN: "s3cret-token" } } } }),
    );
    const claude = await run(service.list(listInput("claude")));
    const docs = claude.definitions.find((definition) => definition.name === "docs")!;
    expect(docs.content).toMatchObject({ env: [{ key: "TOKEN" }] });
    expect(JSON.stringify(claude)).not.toContain("s3cret-token");

    const save = await run(
      saveTargets(service, {
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "user",
        draft: {
          kind: "mcp_server",
          name: "docs",
          transport: "stdio",
          command: "npx",
          args: [],
          env: [{ key: "TOKEN", value: { keep: true } }],
          url: "",
          headers: [],
        },
        targets: [
          {
            runtimeKind: "claude",
            nativeText: "",
            options: {},
            model: null,
            update: { runtimeKind: "claude", id: docs.id, revision: docs.revision },
          },
          { runtimeKind: "codex", nativeText: "", options: {}, model: null, update: null },
        ],
      }),
    );
    expect(save.status).toBe("applied");
    expect(await readFile(join(home, ".codex", "config.toml"), "utf8")).toContain("s3cret-token");
  });

  test("adds a copy for another runtime with the kept secret values of the source copy", async () => {
    const { home, service, workspace } = await setup();
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { docs: { command: "npx", env: { TOKEN: "s3cret-token" } } } }),
    );
    const docs = (await run(service.list(listInput("claude")))).definitions.find(
      (definition) => definition.name === "docs",
    )!;
    const codex = (await run(service.list(listInput("codex")))).creatable.find(
      (item) => item.kind === "mcp_server" && item.level === "user",
    )!;
    const draft = {
      kind: "mcp_server" as const,
      name: "docs",
      transport: "stdio" as const,
      command: "npx",
      args: [],
      env: [{ key: "TOKEN", value: { keep: true as const } }],
      url: "",
      headers: [],
    };
    const file = {
      runtimes: ["codex" as const],
      target: { location: codex.location },
      nativeText: "",
      options: {},
      model: null,
    };

    const withoutSource = await run(
      service.save({ runnerId: TEST_RUNNER_ID, workspace, level: "user", draft, files: [file] }),
    );
    expect(withoutSource.status).toBe("rejected");

    const save = await run(
      service.save({
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "user",
        draft,
        files: [file],
        sourceCopy: { runtimeKind: "claude", id: docs.id },
      }),
    );
    expect(save.status).toBe("applied");
    expect(await readFile(join(home, ".codex", "config.toml"), "utf8")).toContain("s3cret-token");
  });

  test("adds a skill to another runtime with the other files of the source folder", async () => {
    const { home, service, workspace } = await setup();
    const folder = join(home, ".claude", "skills", "lint");
    await mkdir(join(folder, "scripts"), { recursive: true });
    await writeFile(join(folder, "SKILL.md"), "---\nname: lint\ndescription: Lint\n---\nRun it.\n");
    await writeFile(join(folder, "scripts", "check.py"), "print('ok')\n");
    const lint = (await run(service.list(listInput("claude")))).definitions.find(
      (definition) => definition.name === "lint",
    )!;
    const codex = (await run(service.list(listInput("codex")))).creatable.find(
      (item) => item.kind === "skill" && item.level === "user" && item.readers.join() === "codex",
    )!;

    const save = await run(
      service.save({
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "user",
        draft: {
          kind: "skill",
          name: "lint",
          description: "Lint",
          instructions: "Run it.\n",
          invocation: "agent_and_user",
        },
        files: [
          {
            runtimes: ["codex"],
            target: { location: codex.location },
            nativeText: "",
            options: {},
            model: null,
          },
        ],
        sourceCopy: { runtimeKind: "claude", id: lint.id },
      }),
    );
    if (save.status !== "applied") throw new Error("The save was rejected.");
    const [result] = save.results;
    if (result?.outcome !== "saved") throw new Error("The copy was not saved.");
    expect(await readFile(join(dirname(result.path), "scripts", "check.py"), "utf8")).toBe(
      "print('ok')\n",
    );
  });

  test("renames a skill and adds a copy with the files of its folder in one save", async () => {
    const { home, service, workspace } = await setup();
    const folder = join(home, ".claude", "skills", "lint");
    await mkdir(join(folder, "scripts"), { recursive: true });
    await writeFile(join(folder, "SKILL.md"), "---\nname: lint\ndescription: Lint\n---\nRun it.\n");
    await writeFile(join(folder, "scripts", "check.py"), "print('ok')\n");
    const lint = (await run(service.list(listInput("claude")))).definitions.find(
      (definition) => definition.name === "lint",
    )!;
    const codex = (await run(service.list(listInput("codex")))).creatable.find(
      (item) => item.kind === "skill" && item.level === "user" && item.readers.join() === "codex",
    )!;
    const file = { nativeText: "", options: {}, model: null };

    const save = await run(
      service.save({
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "user",
        draft: {
          kind: "skill",
          name: "check",
          description: "Lint",
          instructions: "Run it.\n",
          invocation: "agent_and_user",
        },
        files: [
          {
            ...file,
            runtimes: ["claude"],
            target: { update: { runtimeKind: "claude", id: lint.id, revision: lint.revision } },
          },
          { ...file, runtimes: ["codex"], target: { location: codex.location } },
        ],
      }),
    );
    if (save.status !== "applied") throw new Error("The save was rejected.");
    expect(save.results.map((result) => result.outcome)).toEqual(["saved", "saved"]);
    const added = save.results[1];
    if (added?.outcome !== "saved") throw new Error("The copy was not saved.");
    expect(await readFile(join(dirname(added.path), "scripts", "check.py"), "utf8")).toBe(
      "print('ok')\n",
    );
  });

  test("an edit of several copies keeps the secret value of each copy", async () => {
    const { home, service, workspace } = await setup();
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { docs: { command: "npx", env: { TOKEN: "claude-token" } } } }),
    );
    await mkdir(join(home, ".codex"), { recursive: true });
    await writeFile(
      join(home, ".codex", "config.toml"),
      '[mcp_servers.docs]\ncommand = "npx"\nenv = { TOKEN = "codex-token" }\n',
    );
    const copyOf = async (runtimeKind: "claude" | "codex") => {
      const list = await run(service.list(listInput(runtimeKind)));
      const docs = list.definitions.find((definition) => definition.name === "docs")!;
      return { runtimeKind, id: docs.id, revision: docs.revision };
    };
    const [claude, codex] = [await copyOf("claude"), await copyOf("codex")];

    const save = await run(
      saveTargets(service, {
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "user",
        draft: {
          kind: "mcp_server",
          name: "docs",
          transport: "stdio",
          command: "npx",
          args: ["--fast"],
          env: [{ key: "TOKEN", value: { keep: true } }],
          url: "",
          headers: [],
        },
        targets: [
          { runtimeKind: "claude", nativeText: "", options: {}, model: null, update: claude },
          { runtimeKind: "codex", nativeText: "", options: {}, model: null, update: codex },
        ],
      }),
    );
    expect(save.status).toBe("applied");
    const codexText = await readFile(join(home, ".codex", "config.toml"), "utf8");
    expect(codexText).toContain("codex-token");
    expect(codexText).toContain("--fast");
    expect(await readFile(join(home, ".claude.json"), "utf8")).toContain("claude-token");
  });

  test("rejects a save and a delete when the entry changed after the page read it", async () => {
    const { repo, service, workspace } = await setup({ tracked: [".mcp.json"] });
    await writeFile(
      join(repo, ".mcp.json"),
      JSON.stringify({ mcpServers: { docs: { command: "a" } } }),
    );
    const claude = await run(service.list(listInput("claude")));
    const docs = claude.definitions.find((definition) => definition.name === "docs")!;
    expect(docs.gitTracked).toBe(true);
    await writeFile(
      join(repo, ".mcp.json"),
      JSON.stringify({ mcpServers: { docs: { command: "b" } } }),
    );

    const result = await run(
      saveTargets(service, {
        runnerId: TEST_RUNNER_ID,
        workspace,
        level: "repository",
        draft: {
          kind: "mcp_server",
          name: "docs",
          transport: "stdio",
          command: "c",
          args: [],
          env: [],
          url: "",
          headers: [],
        },
        targets: [
          {
            runtimeKind: "claude",
            nativeText: "",
            options: {},
            model: null,
            update: { runtimeKind: "claude", id: docs.id, revision: docs.revision },
          },
        ],
      }),
    );
    expect(result.status).toBe("rejected");
    expect(result.status === "rejected" ? result.issues : []).toMatchObject([
      { runtimeKind: "claude", field: "runtimes" },
    ]);
    expect(await readFile(join(repo, ".mcp.json"), "utf8")).toContain('"b"');

    const deleted = await run(
      service.delete({
        runnerId: TEST_RUNNER_ID,
        workspace,
        definition: { runtimeKind: "claude", id: docs.id, revision: docs.revision },
      }),
    );
    expect(deleted.status).toBe("conflict");
  });

  test("names a runtime that is not ready, and reads only user assets without a workspace", async () => {
    const { service } = await setup({ ready: ["claude"] });
    const checked = await run(checkSave(service, skillSave(null)));
    expect(
      checked.issues.filter((issue) => issue.field === "runtimes").map((i) => i.runtimeKind),
    ).toEqual(["codex", "opencode"]);
    const repoSave = await run(checkSave(service, skillSave(null, { level: "repository" })));
    expect(repoSave.issues.some((issue) => issue.message.includes("Open a workspace"))).toBe(true);
  });

  test("leaves out the OpenDucktor MCP server and settles sign-in attempts", async () => {
    const { service, workspace } = await setup();
    const connections = await run(
      service.mcpConnections({ runnerId: TEST_RUNNER_ID, workspace, runtimeKind: "codex" }),
    );
    expect(connections.servers.map((server) => server.name)).toEqual(["docs", "failing"]);
    expect(connections.servers[1]?.error).toBe(
      "The runtime could not connect to this server (HTTP 401). The runtime log has the full error.",
    );
    const start = await run(
      service.startMcpSignIn({
        runnerId: TEST_RUNNER_ID,
        workspace,
        runtimeKind: "codex",
        serverName: "docs",
      }),
    );
    expect(start.authorizationUrl).toBe("https://auth.example/start");
    expect(
      await run(service.mcpSignInResult({ runnerId: TEST_RUNNER_ID, attemptId: start.attemptId })),
    ).toEqual({
      outcome: "completed",
    });
    expect(
      await run(service.mcpSignInResult({ runnerId: TEST_RUNNER_ID, attemptId: start.attemptId })),
    ).toEqual({
      outcome: "completed",
    });
    const unknown = await Effect.runPromiseExit(
      service.mcpSignInResult({ runnerId: TEST_RUNNER_ID, attemptId: "missing" }),
    );
    expect(unknown._tag).toBe("Failure");
  });

  test("a new sign-in of a server settles the one before it and stops its wait", async () => {
    let released = 0;
    const { service, workspace } = await setup({
      signInCompletion: Effect.never.pipe(Effect.ensuring(Effect.sync(() => released++))),
    });
    const input = {
      runnerId: TEST_RUNNER_ID,
      workspace,
      runtimeKind: "codex",
      serverName: "docs",
    } as const;
    const first = await run(service.startMcpSignIn(input));
    const firstResult = run(
      service.mcpSignInResult({ runnerId: TEST_RUNNER_ID, attemptId: first.attemptId }),
    );
    await run(service.startMcpSignIn(input));

    expect(await firstResult).toEqual({
      outcome: "failed",
      message: "A newer sign-in of this server replaced this one.",
    });
    expect(released).toBe(1);
    expect(
      await run(service.mcpSignInResult({ runnerId: TEST_RUNNER_ID, attemptId: first.attemptId })),
    ).toEqual({
      outcome: "failed",
      message: "A newer sign-in of this server replaced this one.",
    });
  });
});
