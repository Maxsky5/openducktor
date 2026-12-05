import { CLAUDE_MODEL } from "./agent-asset-settings";
import { afterEach, describe, expect, test } from "bun:test";
import {
  access,
  lstat,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { AgentAssetOptions } from "@openducktor/contracts";
import type { ResolvedAgentAssetDraft } from "../../ports/runtime-agent-asset-port";
import { createMarkdownAgentStore, createSkillFolderStore } from "./asset-stores";
import { createConfigTableStore } from "./config-table-store";
import { claudeMcpDialect, codexMcpDialect } from "./mcp-table-dialects";
import { jsonConfigCodec, tomlConfigCodec } from "./config-document-codecs";
import { openCodeMcpDialect, openCodeV1McpDialect } from "./opencode-table-dialects";
import { createCodexAgentStore } from "./codex-agent-store";
import { createOpenCodeAgentStore } from "./opencode-agent-store";
import { withCodexSkillPolicy } from "./codex-skill-policy";

const folders: string[] = [];
const tempFolder = async () => {
  const folder = await mkdtemp(join(tmpdir(), "odt-agent-assets-"));
  folders.push(folder);
  return folder;
};
afterEach(async () => {
  await Promise.all(
    folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })),
  );
});

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const skillDraft = (
  name: string,
  instructions = "Do the work.\n",
): Extract<ResolvedAgentAssetDraft, { kind: "skill" }> => ({
  kind: "skill",
  name,
  description: "A skill",
  instructions,
  invocation: "agent_and_user",
});

const mcpDraft = (
  fields: Partial<Extract<ResolvedAgentAssetDraft, { kind: "mcp_server" }>>,
): ResolvedAgentAssetDraft => ({
  kind: "mcp_server",
  name: "docs",
  transport: "stdio",
  command: "npx",
  args: ["docs-mcp"],
  env: [{ key: "TOKEN", value: "secret-value" }],
  url: "",
  headers: [],
  ...fields,
});

describe("skill folder store", () => {
  test("keeps unknown front matter and other files when it edits and renames a skill", async () => {
    const root = await tempFolder();
    await mkdir(join(root, "review"));
    await writeFile(
      join(root, "review", "SKILL.md"),
      "---\nname: review\ndescription: Old\n# keep this comment\nallowed-tools: Read\n---\n\nOld body\n",
    );
    await writeFile(join(root, "review", "helper.sh"), "echo hi\n");
    const store = createSkillFolderStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["claude"],
      root: null,
    });
    const [entry] = await run(store.list());
    expect(entry?.content).toEqual({
      kind: "skill",
      instructions: "Old body\n",
      invocation: "agent_and_user",
      native: {
        format: "yaml",
        text: "",
        options: { "allowed-tools": "Read" },
      },
    });

    await run(
      store.write({
        previous: entry ?? null,
        draft: { ...skillDraft("code-review", "New body\n"), description: "New" },
        nativeText: "# keep this comment\nallowed-tools: Read, Grep\n",
        options: {},
        model: null,
      }),
    );

    const text = await readFile(join(root, "code-review", "SKILL.md"), "utf8");
    expect(text).toContain("name: code-review");
    expect(text).toContain("# keep this comment");
    expect(text).toContain("allowed-tools: Read, Grep");
    expect(text).toContain("New body");
    expect(await readFile(join(root, "code-review", "helper.sh"), "utf8")).toBe("echo hi\n");
  });

  test("writes the runtime options that change, and keeps the form of the others", async () => {
    const root = await tempFolder();
    await mkdir(join(root, "review"));
    await writeFile(
      join(root, "review", "SKILL.md"),
      "---\nname: review\ndescription: Reviews\nallowed-tools: Read, Grep\ncontext: fork\n---\n\nBody\n",
    );
    const store = createSkillFolderStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["claude"],
      root: null,
    });
    const [entry] = await run(store.list());
    expect(entry?.content).toMatchObject({
      native: { text: "", options: { "allowed-tools": "Read, Grep", context: "fork" } },
    });
    const draft = { ...skillDraft("review", "Body\n"), description: "Reviews" };

    await run(
      store.write({
        previous: entry ?? null,
        draft,
        nativeText: "",
        options: { "allowed-tools": "Read, Grep", effort: "high" },
        model: null,
      }),
    );

    const text = await readFile(join(root, "review", "SKILL.md"), "utf8");
    expect(text).toContain("allowed-tools: Read, Grep\n");
    expect(text).toContain("effort: high\n");
    expect(text).not.toContain("context:");
    expect(store.validate(draft, "effort: low\n", null, { effort: "high" })).toEqual([
      {
        runtimeKind: null,
        field: "nativeText",
        message: "Set effort in the options, not in the text.",
      },
    ]);
  });

  test("edits a nested option and keeps the other fields of its object in the text", async () => {
    const root = await tempFolder();
    await mkdir(join(root, "review"));
    await writeFile(
      join(root, "review", "SKILL.md"),
      "---\nname: review\ndescription: Reviews\nmetadata:\n  short-description: Old\n  author: me\n---\n\nBody\n",
    );
    const store = createSkillFolderStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["codex", "opencode"],
      root: null,
    });
    const [entry] = await run(store.list());
    expect(entry?.content).toMatchObject({
      native: {
        text: "metadata:\n  author: me\n",
        options: { "metadata.short-description": "Old" },
      },
    });
    const draft = { ...skillDraft("review", "Body\n"), description: "Reviews" };
    const write = (nativeText: string, options: Record<string, string>) =>
      run(store.list()).then(([current]) =>
        run(store.write({ previous: current ?? null, draft, nativeText, options, model: null })),
      );

    await write("metadata:\n  author: me\n", { "metadata.short-description": "New" });
    expect(await readFile(join(root, "review", "SKILL.md"), "utf8")).toContain(
      "metadata:\n  short-description: New\n  author: me\n",
    );

    await write("metadata:\n  author: me\n", {});
    expect(await readFile(join(root, "review", "SKILL.md"), "utf8")).toContain(
      "metadata:\n  author: me\n---",
    );

    await write("", { "metadata.short-description": "Again" });
    await write("", {});
    expect(await readFile(join(root, "review", "SKILL.md"), "utf8")).not.toContain("metadata");
    expect(
      store.validate(draft, "metadata:\n  short-description: Text\n", null, {
        "metadata.short-description": "New",
      }),
    ).toEqual([
      {
        runtimeKind: null,
        field: "nativeText",
        message: "Set metadata.short-description in the options, not in the text.",
      },
    ]);
  });

  test("keeps the folder name when the edit keeps the skill name", async () => {
    const root = await tempFolder();
    await mkdir(join(root, "code-review"));
    await writeFile(
      join(root, "code-review", "SKILL.md"),
      "---\nname: review\ndescription: A\n---\nBody\n",
    );
    const store = createSkillFolderStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["claude"],
      root: null,
    });
    const [entry] = await run(store.list());
    await run(
      store.write({
        previous: entry ?? null,
        draft: skillDraft("review"),
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    expect(await readFile(join(root, "code-review", "SKILL.md"), "utf8")).toContain("Do the work.");
  });

  test("leaves a skill where it was when a rename cannot render", async () => {
    const root = await tempFolder();
    await mkdir(join(root, "review"));
    await writeFile(
      join(root, "review", "SKILL.md"),
      "---\nname: review\ndescription: A\n---\nBody\n",
    );
    const store = createSkillFolderStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["claude"],
      root: null,
    });
    const [entry] = await run(store.list());
    const exit = await Effect.runPromiseExit(
      store.write({
        previous: entry ?? null,
        draft: skillDraft("renamed"),
        nativeText: "a: [\n",
        options: {},
        model: null,
      }),
    );
    expect(exit._tag).toBe("Failure");
    expect(await readFile(join(root, "review", "SKILL.md"), "utf8")).toContain("description: A");
  });

  // Windows needs extra rights to create a link.
  test.skipIf(process.platform === "win32")(
    "puts a renamed skill back when its file cannot be written",
    async () => {
      const repo = await tempFolder();
      const outside = await tempFolder();
      await writeFile(join(outside, "SKILL.md"), "---\nname: review\ndescription: A\n---\nBody\n");
      await mkdir(join(repo, "review"));
      await symlink(join(outside, "SKILL.md"), join(repo, "review", "SKILL.md"));
      const store = createSkillFolderStore({
        level: "repository",
        source: "repository",
        path: repo,
        readers: ["claude"],
        root: repo,
      });
      const [entry] = await run(store.list());
      const exit = await Effect.runPromiseExit(
        store.write({
          previous: entry ?? null,
          draft: skillDraft("renamed"),
          nativeText: "",
          options: {},
          model: null,
        }),
      );
      expect(exit._tag).toBe("Failure");
      expect(await readdir(repo)).toEqual(["review"]);
    },
  );

  test("a new skill copy takes the other files of its source folder", async () => {
    const source = await tempFolder();
    await writeFile(join(source, "SKILL.md"), "---\nname: lint\ndescription: Old\n---\nOld\n");
    await mkdir(join(source, "scripts"));
    await writeFile(join(source, "scripts", "check.py"), "print('ok')\n");
    const root = await tempFolder();
    const store = createSkillFolderStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["claude"],
      root: null,
    });
    await run(
      store.write({
        previous: null,
        draft: skillDraft("lint"),
        nativeText: "",
        options: {},
        model: null,
        sourceFile: join(source, "SKILL.md"),
      }),
    );
    expect(await readFile(join(root, "lint", "scripts", "check.py"), "utf8")).toBe("print('ok')\n");
    expect(await readFile(join(root, "lint", "SKILL.md"), "utf8")).toContain("Do the work.");
  });

  test("a new skill copy of a linked folder takes the files of the linked folder", async () => {
    const real = await tempFolder();
    await writeFile(join(real, "SKILL.md"), "---\nname: lint\ndescription: Old\n---\nOld\n");
    await writeFile(join(real, "notes.md"), "Notes\n");
    const skills = await tempFolder();
    await symlink(real, join(skills, "lint"), "junction");
    const root = await tempFolder();
    const store = createSkillFolderStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["claude"],
      root: null,
    });
    await run(
      store.write({
        previous: null,
        draft: skillDraft("lint"),
        nativeText: "",
        options: {},
        model: null,
        sourceFile: join(skills, "lint", "SKILL.md"),
      }),
    );
    expect((await lstat(join(root, "lint"))).isDirectory()).toBe(true);
    expect(await readFile(join(root, "lint", "notes.md"), "utf8")).toBe("Notes\n");
    expect(await readFile(join(real, "SKILL.md"), "utf8")).toContain("Old");
  });

  test("fails a write when the file changed after the read", async () => {
    const root = await tempFolder();
    await mkdir(join(root, "review"));
    await writeFile(
      join(root, "review", "SKILL.md"),
      "---\nname: review\ndescription: A\n---\nBody\n",
    );
    const store = createSkillFolderStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["claude"],
      root: null,
    });
    const [entry] = await run(store.list());
    await writeFile(
      join(root, "review", "SKILL.md"),
      "---\nname: review\ndescription: B\n---\nBody\n",
    );

    const exit = await Effect.runPromiseExit(
      store.write({
        previous: entry ?? null,
        draft: skillDraft("review"),
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    expect(exit._tag).toBe("Failure");
    expect(await readFile(join(root, "review", "SKILL.md"), "utf8")).toContain("description: B");

    const rename = await Effect.runPromiseExit(
      store.write({
        previous: entry ?? null,
        draft: skillDraft("code-review"),
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    expect(rename._tag).toBe("Failure");
    expect(await readdir(root)).toEqual(["review"]);
  });

  test("keeps a front matter value that ends with three dashes", async () => {
    const root = await tempFolder();
    await mkdir(join(root, "review"));
    const text = "---\nname: review\ndescription: Use it wisely ---\n---\n\nBody\n";
    await writeFile(join(root, "review", "SKILL.md"), text);
    const store = createSkillFolderStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["claude"],
      root: null,
    });
    const [entry] = await run(store.list());
    expect(entry).toMatchObject({ description: "Use it wisely ---" });

    await run(
      store.write({
        previous: entry ?? null,
        draft: { ...skillDraft("review", "Body\n"), description: "Use it wisely ---" },
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    expect(await readFile(join(root, "review", "SKILL.md"), "utf8")).toContain(
      "description: Use it wisely ---\n---\n\nBody\n",
    );
  });

  test("creates a new skill and removes the whole folder on delete", async () => {
    const root = await tempFolder();
    const store = createSkillFolderStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["codex"],
      root: null,
    });
    await run(
      store.write({
        previous: null,
        draft: skillDraft("lint"),
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    const [entry] = await run(store.list());
    expect(entry?.name).toBe("lint");
    await writeFile(join(root, "lint", "extra.md"), "x");

    await run(store.remove(entry!));
    expect(await run(store.list())).toEqual([]);
    expect(await Bun.file(join(root, "lint", "extra.md")).exists()).toBe(false);
    expect(await readdir(root)).toEqual([]);
  });

  test("reports invalid native YAML and common keys as issues", () => {
    const store = createSkillFolderStore({
      level: "user",
      source: "user",
      path: "/none",
      readers: ["claude"],
      root: null,
    });
    expect(store.validate(skillDraft("a"), "name: other\n", null, {})[0]?.field).toBe("nativeText");
    expect(store.validate(skillDraft("a"), "a: [\n", null, {})[0]?.field).toBe("nativeText");
    expect(store.validate(skillDraft("a"), "model: sonnet\n", null, {})).toEqual([]);
  });
});

describe("skill invocation", () => {
  test("a shared folder gets the front matter key and the Codex policy, and keeps other policy", async () => {
    const root = await tempFolder();
    await mkdir(join(root, "release", "agents"), { recursive: true });
    await writeFile(join(root, "release", "SKILL.md"), "---\nname: release\n---\n\nShip it.\n");
    await writeFile(
      join(root, "release", "agents", "openai.yaml"),
      "interface:\n  display_name: Release\n",
    );
    const store = withCodexSkillPolicy(
      createSkillFolderStore({
        level: "user",
        source: "user",
        path: root,
        readers: ["codex", "opencode", "antigravity"],
        root: null,
      }),
    );
    const save = async (
      invocation: "user_only" | "agent_and_user",
      edit: (options: AgentAssetOptions) => AgentAssetOptions = (options) => options,
    ) => {
      const [entry] = await run(store.list());
      const options = entry?.content.kind === "skill" ? entry.content.native.options : {};
      await run(
        store.write({
          previous: entry ?? null,
          draft: { ...skillDraft("release", "Ship it.\n"), invocation },
          nativeText: "",
          options: edit(options),
          model: null,
        }),
      );
    };

    await save("user_only");
    expect(await readFile(join(root, "release", "SKILL.md"), "utf8")).toContain(
      "disable-model-invocation: true\n",
    );
    expect(await readFile(join(root, "release", "agents", "openai.yaml"), "utf8")).toBe(
      "interface:\n  display_name: Release\npolicy:\n  allow_implicit_invocation: false\n",
    );
    const [entry] = await run(store.list());
    expect(entry?.content).toMatchObject({ kind: "skill", invocation: "user_only" });

    await save("agent_and_user");
    expect(await readFile(join(root, "release", "SKILL.md"), "utf8")).not.toContain(
      "disable-model-invocation",
    );
    expect(await readFile(join(root, "release", "agents", "openai.yaml"), "utf8")).toBe(
      "interface:\n  display_name: Release\n",
    );

    await save("agent_and_user", (options) => ({
      ...options,
      "interface.short_description": "Ships a release",
    }));
    expect(await readFile(join(root, "release", "SKILL.md"), "utf8")).not.toContain("interface");
    expect(await readFile(join(root, "release", "agents", "openai.yaml"), "utf8")).toBe(
      "interface:\n  display_name: Release\n  short_description: Ships a release\n",
    );
    const [edited] = await run(store.list());
    expect(edited?.content).toMatchObject({
      native: {
        options: {
          "interface.display_name": "Release",
          "interface.short_description": "Ships a release",
        },
      },
    });

    await save("agent_and_user", () => ({}));
    expect(await readFile(join(root, "release", "SKILL.md"), "utf8")).toContain("name: release");
    expect(await exists(join(root, "release", "agents", "openai.yaml"))).toBe(false);
  });

  test("a Codex policy file that holds only the policy goes away with it", async () => {
    const root = await tempFolder();
    const store = withCodexSkillPolicy(
      createSkillFolderStore({
        level: "user",
        source: "user",
        path: root,
        readers: ["codex"],
        root: null,
      }),
    );
    const policy = join(root, "lint", "agents", "openai.yaml");
    await run(
      store.write({
        previous: null,
        draft: { ...skillDraft("lint"), invocation: "user_only" },
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    expect(await readFile(policy, "utf8")).toBe("policy:\n  allow_implicit_invocation: false\n");
    const [entry] = await run(store.list());
    await run(
      store.write({
        previous: entry ?? null,
        draft: { ...skillDraft("lint"), invocation: "agent_and_user" },
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    expect(await Bun.file(policy).exists()).toBe(false);
  });
});

describe("subagent stores", () => {
  test("a new OpenCode agent is a subagent unless its native text sets the mode", async () => {
    const root = await tempFolder();
    const store = createOpenCodeAgentStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["opencode"],
      root: null,
    });
    const draft = (name: string) => ({
      kind: "subagent" as const,
      name,
      description: "Reviews",
      instructions: "Review.\n",
    });
    await run(
      store.write({ previous: null, draft: draft("a"), nativeText: "", options: {}, model: null }),
    );
    await run(
      store.write({
        previous: null,
        draft: draft("b"),
        nativeText: "mode: all\n",
        options: {},
        model: null,
      }),
    );
    expect(await readFile(join(root, "a.md"), "utf8")).toContain("mode: subagent\n");
    expect(await readFile(join(root, "b.md"), "utf8")).toContain("mode: all\n");
    expect(await readFile(join(root, "b.md"), "utf8")).not.toContain("mode: subagent");
  });

  test("Claude agents take the name from the front matter", async () => {
    const root = await tempFolder();
    await writeFile(
      join(root, "file.md"),
      "---\nname: reviewer\ndescription: Reviews\n---\nPrompt\n",
    );
    const store = createMarkdownAgentStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["claude"],
      root: null,
      nameFrom: "frontmatter",
      model: CLAUDE_MODEL,
    });
    expect(await run(store.list())).toMatchObject([
      { key: "file", name: "reviewer", description: "Reviews" },
    ]);
  });

  test("OpenCode agents take the file name and read an unquoted colon as OpenCode does", async () => {
    const root = await tempFolder();
    await writeFile(
      join(root, "review.md"),
      "---\ndescription: Review: commits\ndisabled: true\n---\nPrompt\n",
    );
    const store = createOpenCodeAgentStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["opencode"],
      root: null,
    });
    expect(await run(store.list())).toMatchObject([
      { key: "review", name: "review", description: "Review: commits", disabledInEntry: true },
    ]);
  });

  test("an OpenCode agent file with a name in its front matter takes that name", async () => {
    const root = await tempFolder();
    await writeFile(join(root, "review.md"), "---\nname: reviewer\n---\nPrompt\n");
    const store = createOpenCodeAgentStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["opencode"],
      root: null,
    });
    expect(await run(store.list())).toMatchObject([{ key: "review", name: "reviewer" }]);
  });

  test("Codex agents keep other TOML keys and comments", async () => {
    const root = await tempFolder();
    await writeFile(
      join(root, "reviewer.toml"),
      '# Reviewer role\nname = "reviewer"\ndescription = "Old"\nmodel = "gpt-5"\ndeveloper_instructions = """\nOld\n"""\n',
    );
    const store = createCodexAgentStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["codex"],
      root: null,
    });
    const [entry] = await run(store.list());
    expect(entry?.content).toEqual({
      kind: "subagent",
      instructions: "Old\n",
      model: { model: "gpt-5", effort: null },
      native: { format: "toml", text: "", options: {} },
    });
    await run(
      store.write({
        previous: entry ?? null,
        draft: {
          kind: "subagent",
          name: "reviewer",
          description: "New",
          instructions: "Review.\n",
        },
        nativeText: "",
        options: {},
        model: { model: "gpt-5.5", effort: "high" },
      }),
    );
    const text = await readFile(join(root, "reviewer.toml"), "utf8");
    expect(text).toContain("# Reviewer role");
    expect(text).toContain('description = "New"');
    expect(text).toContain('model = "gpt-5.5"');
    expect(text).toContain('model_reasoning_effort = "high"');
    expect(
      store.validate(
        { kind: "subagent", name: "x", description: "d", instructions: " " },
        "",
        null,
        {},
      ),
    ).toEqual([
      {
        runtimeKind: null,
        field: "instructions",
        message: "Codex needs instructions for a subagent.",
      },
    ]);
  });
  test("Codex agents read dotted options and write them into their tables", async () => {
    const root = await tempFolder();
    await writeFile(
      join(root, "reviewer.toml"),
      'name = "reviewer"\ndescription = "Reviews"\ndeveloper_instructions = "Review."\n\n[features]\nshell_tool = false\nweb_search = true\n',
    );
    const store = createCodexAgentStore({
      level: "user",
      source: "user",
      path: root,
      readers: ["codex"],
      root: null,
    });
    const [entry] = await run(store.list());
    expect(entry?.content).toMatchObject({
      native: {
        text: "[features]\nweb_search = true\n",
        options: { "features.shell_tool": false },
      },
    });

    await run(
      store.write({
        previous: entry ?? null,
        draft: {
          kind: "subagent",
          name: "reviewer",
          description: "Reviews",
          instructions: "Review.",
        },
        nativeText: "[features]\nweb_search = true\n",
        options: { "features.apps": false, "skills.bundled.enabled": false },
        model: null,
      }),
    );

    const [updated] = await run(store.list());
    expect(updated?.content).toMatchObject({
      native: {
        text: "[features]\nweb_search = true\n",
        options: { "features.apps": false, "skills.bundled.enabled": false },
      },
    });
  });
});

describe("MCP table stores", () => {
  test("a Claude remote entry keeps its transport type on a save", () => {
    const draft = mcpDraft({ transport: "remote", url: "wss://docs.example/mcp" });
    if (draft.kind !== "mcp_server") throw new Error("Expected an MCP server draft.");
    for (const type of ["ws", "sse", "streamable-http", "http"]) {
      expect(claudeMcpDialect.write(draft, { type, url: "wss://old" }, null)).toMatchObject({
        type,
      });
    }
    expect(claudeMcpDialect.write(draft, { type: "stdio", command: "x" }, null)).toMatchObject({
      type: "http",
    });
  });

  test("refuses an OpenCode option value that OpenCode would reject", () => {
    const store = createConfigTableStore({
      level: "user",
      source: "user",
      file: "/home/opencode.json",
      section: ["mcp", "servers"],
      readers: ["opencode"],
      root: null,
      codec: jsonConfigCodec,
      dialect: openCodeMcpDialect,
    });
    const issues = (options: AgentAssetOptions) =>
      store.validate(mcpDraft({}), "", null, options).map((item) => item.message);

    expect(issues({ "timeout.startup": 0 })).toEqual([
      "timeout.startup: Too small: expected number to be >0.",
    ]);
    expect(issues({ "timeout.startup": 60000 })).toEqual([]);
  });

  test("refuses a V2 option for a server in the older OpenCode table", () => {
    const store = createConfigTableStore({
      level: "user",
      source: "user",
      file: "/home/opencode.json",
      section: ["mcp"],
      readers: ["opencode"],
      root: null,
      codec: jsonConfigCodec,
      dialect: openCodeV1McpDialect,
    });

    expect(
      store
        .validate(mcpDraft({}), "", null, { "timeout.startup": 60000 })
        .map((item) => item.message),
    ).toEqual([
      "This server is in the older `mcp` table of OpenCode, which does not read timeout.startup. Set `timeout` in milliseconds in the other fields instead.",
    ]);
    expect(store.validate(mcpDraft({}), "", null, { codemode: true })).toEqual([]);
  });

  test("edits one OpenCode JSONC entry and keeps comments, other entries, and the toggle", async () => {
    const root = await tempFolder();
    const file = join(root, "opencode.jsonc");
    await writeFile(
      file,
      '{\n  // my config\n  "mcp": { "servers": {\n    "docs": { "type": "local", "command": ["old"], "disabled": true, "timeout": 5 },\n    "other": { "type": "remote", "url": "https://x" }\n  } }\n}\n',
    );
    const store = createConfigTableStore({
      level: "user",
      source: "user",
      file,
      section: ["mcp", "servers"],
      readers: ["opencode"],
      root: null,
      codec: jsonConfigCodec,
      dialect: openCodeMcpDialect,
    });
    const entries = await run(store.list());
    const docs = entries.find((entry) => entry.key === "docs");
    expect(docs).toMatchObject({ disabledInEntry: true });
    expect(docs?.content).toMatchObject({
      command: "old",
      args: [],
      native: { text: '{\n  "timeout": 5\n}\n' },
    });

    await run(
      store.write({
        previous: docs ?? null,
        draft: mcpDraft({}),
        nativeText: '{ "timeout": 5 }',
        options: {},
        model: null,
      }),
    );

    const text = await readFile(file, "utf8");
    expect(text).toContain("// my config");
    expect(text).toContain('"other"');
    const saved = (await run(store.list())).find((entry) => entry.key === "docs");
    expect(saved).toMatchObject({ disabledInEntry: true });
    expect(saved?.content).toMatchObject({
      command: "npx",
      args: ["docs-mcp"],
      env: [{ key: "TOKEN", value: "secret-value" }],
    });
  });

  test("keeps OpenCode OAuth settings on the host and unchanged on a save", async () => {
    const root = await tempFolder();
    const file = join(root, "opencode.json");
    await writeFile(
      file,
      '{ "mcp": { "servers": { "docs": { "type": "remote", "url": "https://a", "oauth": { "client_secret": "s3cret" } } } } }\n',
    );
    const store = createConfigTableStore({
      level: "user",
      source: "user",
      file,
      section: ["mcp", "servers"],
      readers: ["opencode"],
      root: null,
      codec: jsonConfigCodec,
      dialect: openCodeMcpDialect,
    });
    const [docs] = await run(store.list());
    expect(JSON.stringify(docs?.content)).not.toContain("s3cret");
    expect(store.validate(mcpDraft({}), '{ "oauth": false }', null, {})[0]?.message).toContain(
      "keeps oauth",
    );

    await run(
      store.write({
        previous: docs ?? null,
        draft: mcpDraft({ transport: "remote", url: "https://b", command: "", args: [], env: [] }),
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    expect(await readFile(file, "utf8")).toContain('"client_secret": "s3cret"');
  });

  test("renames a Codex entry in place and keeps comments", async () => {
    const root = await tempFolder();
    const file = join(root, "config.toml");
    await writeFile(
      file,
      'model = "gpt-5"\n# servers\n[mcp_servers.docs]\ncommand = "old"\nenabled = false\n\n[mcp_servers.keep]\nurl = "https://keep"\n',
    );
    const store = createConfigTableStore({
      level: "user",
      source: "user",
      file,
      section: ["mcp_servers"],
      readers: ["codex"],
      root: null,
      codec: tomlConfigCodec,
      dialect: codexMcpDialect,
    });
    const docs = (await run(store.list())).find((entry) => entry.key === "docs");
    await run(
      store.write({
        previous: docs ?? null,
        draft: mcpDraft({
          name: "docs2",
          transport: "remote",
          url: "https://docs",
          command: "",
          args: [],
          env: [],
        }),
        nativeText: "",
        options: {},
        model: null,
      }),
    );
    const text = await readFile(file, "utf8");
    expect(text).toContain('model = "gpt-5"');
    expect(text).toContain("[mcp_servers.keep]");
    expect(text).not.toContain("[mcp_servers.docs]\n");
    const renamed = (await run(store.list())).find((entry) => entry.key === "docs2");
    expect(renamed).toMatchObject({ disabledInEntry: true });
    expect(renamed?.content).toMatchObject({ transport: "remote", url: "https://docs" });
  });

  test("refuses a new entry whose name exists and an entry that changed after the read", async () => {
    const root = await tempFolder();
    const file = join(root, ".mcp.json");
    await writeFile(file, '{ "mcpServers": { "docs": { "command": "a" } } }\n');
    const store = createConfigTableStore({
      level: "repository",
      source: "repository",
      file,
      section: ["mcpServers"],
      readers: ["claude"],
      root: null,
      codec: jsonConfigCodec,
      dialect: claudeMcpDialect,
    });
    const created = await Effect.runPromise(
      Effect.flip(
        store.write({
          previous: null,
          draft: mcpDraft({}),
          nativeText: "",
          options: {},
          model: null,
        }),
      ),
    );
    expect(created).toMatchObject({ field: "name" });

    const [docs] = await run(store.list());
    await writeFile(file, '{ "mcpServers": { "docs": { "command": "b" } } }\n');
    const edited = await Effect.runPromise(
      Effect.flip(
        store.write({
          previous: docs ?? null,
          draft: mcpDraft({}),
          nativeText: "",
          options: {},
          model: null,
        }),
      ),
    );
    expect(edited).toMatchObject({ field: "revision" });
  });
});
