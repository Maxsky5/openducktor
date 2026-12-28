import { Effect } from "effect";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RuntimeKind, RuntimeProfileSettings } from "@openducktor/contracts";
import {
  resolveUsageLocations,
  usageHistoryKeys,
  resolveUsageSourcesAsync,
  toPublicUsageSource,
} from "./usage-locations";

const home = path.join(path.sep, "home", "u");

describe("resolveUsageLocations", () => {
  test("uses the default folder of each runtime", () => {
    expect(resolveUsageLocations({}, home)).toEqual({
      claude: path.join(home, ".claude", "projects"),
      codex: [
        path.join(home, ".codex", "sessions"),
        path.join(home, ".codex", "archived_sessions"),
      ],
      opencode: { directory: path.join(home, ".local", "share", "opencode"), databaseFile: null },
      antigravity: path.join(home, ".gemini", "antigravity-cli", "conversations"),
    });
  });

  test("follows the folder variables of each runtime", () => {
    const root = path.join(path.sep, "data");
    expect(
      resolveUsageLocations(
        {
          CLAUDE_CONFIG_DIR: path.join(root, "c"),
          CODEX_HOME: path.join(root, "x"),
          XDG_DATA_HOME: root,
          OPENCODE_DB: "custom.db",
        },
        home,
      ),
    ).toEqual({
      claude: path.join(root, "c", "projects"),
      codex: [path.join(root, "x", "sessions"), path.join(root, "x", "archived_sessions")],
      opencode: {
        directory: path.join(root, "opencode"),
        databaseFile: path.resolve(root, "opencode", "custom.db"),
      },
      // The Antigravity CLI reads no variable that moves its history.
      antigravity: path.join(home, ".gemini", "antigravity-cli", "conversations"),
    });
  });
});

const profile = (
  overrides: Partial<RuntimeProfileSettings> & {
    id: string;
    runtimeKind: RuntimeKind;
    name: string;
  },
): RuntimeProfileSettings => ({
  enabled: true,
  executablePath: `/bin/${overrides.runtimeKind}`,
  loginFolder: null,
  arguments: [],
  environment: [],
  ...overrides,
});

test("history keys identify shared folders without disclosing paths or matching a different folder", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "odt-usage-keys-"));
  try {
    const first = path.join(root, "first");
    const link = path.join(root, "link");
    const second = path.join(root, "second");
    mkdirSync(first);
    symlinkSync(first, link);
    mkdirSync(second);
    const identify = (loginFolder: string) =>
      Effect.runPromise(
        usageHistoryKeys({}, home, [
          profile({ id: "work", name: "Work", runtimeKind: "codex", loginFolder }),
        ]),
      );
    const sources = await identify(first);
    expect(sources).toHaveLength(1);
    expect(JSON.stringify(sources)).not.toContain(root);
    expect(await identify(link)).toEqual(sources);
    expect((await identify(second))[0]?.key).not.toEqual(sources[0]?.key);
    expect(await identify(path.join(root, "absent"))).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("resolveUsageSourcesAsync", () => {
  test("deduplicates profiles sharing a history folder and merges their names", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "odt-usage-locations-"));
    try {
      const realClaude = path.join(root, "claude-shared");
      const linkedClaude = path.join(root, "claude-link");
      const realCodex = path.join(root, "codex-work");
      const linkedCodex = path.join(root, "codex-work-link");
      mkdirSync(path.join(realClaude, "projects"), { recursive: true });
      mkdirSync(realCodex, { recursive: true });
      symlinkSync(realClaude, linkedClaude);
      symlinkSync(realCodex, linkedCodex);

      const sources = await resolveUsageSourcesAsync({}, home, [
        profile({
          id: "claude-a",
          runtimeKind: "claude",
          name: "Claude Work",
          loginFolder: realClaude,
        }),
        profile({
          id: "claude-b",
          runtimeKind: "claude",
          name: "Claude Personal",
          loginFolder: linkedClaude,
        }),
        profile({
          id: "codex-a",
          runtimeKind: "codex",
          name: "Codex Work",
          loginFolder: realCodex,
        }),
        profile({
          id: "codex-b",
          runtimeKind: "codex",
          name: "Codex Link",
          loginFolder: linkedCodex,
        }),
        profile({ id: "opencode-a", runtimeKind: "opencode", name: "OpenCode Work" }),
        profile({ id: "opencode-b", runtimeKind: "opencode", name: "OpenCode Personal" }),
      ]);

      const [expectedClaude, expectedCodex, expectedOpenCode] = await resolveUsageSourcesAsync(
        {},
        home,
        [
          profile({
            id: "claude-ref",
            runtimeKind: "claude",
            name: "Ref",
            loginFolder: realClaude,
          }),
          profile({ id: "codex-ref", runtimeKind: "codex", name: "Ref", loginFolder: realCodex }),
          profile({ id: "opencode-ref", runtimeKind: "opencode", name: "Ref" }),
        ],
      );

      expect(sources).toEqual([
        {
          id: expectedClaude!.id,
          runtimeKind: "claude",
          runtimeProfileNames: ["Claude Work", "Claude Personal"],
          projectsDirectory: path.join(realClaude, "projects"),
        },
        {
          id: expectedCodex!.id,
          runtimeKind: "codex",
          runtimeProfileNames: ["Codex Work", "Codex Link"],
          sessionDirectories: [
            path.join(realCodex, "sessions"),
            path.join(realCodex, "archived_sessions"),
          ],
        },
        {
          id: expectedOpenCode!.id,
          runtimeKind: "opencode",
          runtimeProfileNames: ["OpenCode Work", "OpenCode Personal"],
          directory: path.join(home, ".local", "share", "opencode"),
          databaseFile: null,
        },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("separates distinct Claude and Codex login folders", async () => {
    const claudeWork = path.join(home, ".claude-work");
    const codexWork = path.join(home, ".codex-work");

    const sources = await resolveUsageSourcesAsync({}, home, [
      profile({ id: "claude", runtimeKind: "claude", name: "Claude" }),
      profile({
        id: "claude-work",
        runtimeKind: "claude",
        name: "Claude Work",
        loginFolder: claudeWork,
      }),
      profile({ id: "codex", runtimeKind: "codex", name: "Codex" }),
      profile({
        id: "codex-work",
        runtimeKind: "codex",
        name: "Codex Work",
        loginFolder: codexWork,
      }),
    ]);

    expect(sources).toHaveLength(4);
    expect(new Set(sources.map((source) => source.id)).size).toBe(4);
    expect(sources[0]).toMatchObject({
      runtimeKind: "claude",
      runtimeProfileNames: ["Claude"],
      projectsDirectory: path.join(home, ".claude", "projects"),
    });
    expect(sources[1]).toMatchObject({
      runtimeKind: "claude",
      runtimeProfileNames: ["Claude Work"],
      projectsDirectory: path.join(claudeWork, "projects"),
    });
    expect(sources[2]).toMatchObject({
      runtimeKind: "codex",
      runtimeProfileNames: ["Codex"],
      sessionDirectories: [
        path.join(home, ".codex", "sessions"),
        path.join(home, ".codex", "archived_sessions"),
      ],
    });
    expect(sources[3]).toMatchObject({
      runtimeKind: "codex",
      runtimeProfileNames: ["Codex Work"],
      sessionDirectories: [
        path.join(codexWork, "sessions"),
        path.join(codexWork, "archived_sessions"),
      ],
    });
  });

  test("excludes disabled and unconfigured profiles", async () => {
    const sources = await resolveUsageSourcesAsync({}, home, [
      profile({ id: "claude-disabled", runtimeKind: "claude", name: "Disabled", enabled: false }),
      profile({
        id: "codex-empty",
        runtimeKind: "codex",
        name: "Empty Path",
        executablePath: "   ",
      }),
      profile({ id: "opencode", runtimeKind: "opencode", name: "OpenCode" }),
    ]);

    expect(sources.map((source) => source.runtimeKind)).toEqual(["opencode"]);
  });

  test("produces opaque deterministic IDs without path segments", async () => {
    const sources = await resolveUsageSourcesAsync({}, home, [
      profile({
        id: "claude-secret",
        runtimeKind: "claude",
        name: "Work",
        loginFolder: path.join(home, "secret-tenant-account", "claude-dir"),
      }),
    ]);

    const source = sources[0];
    expect(source?.id).toMatch(/^[a-f0-9]{16}$/);
    expect(toPublicUsageSource(source!)).toEqual({
      id: source!.id,
      runtimeKind: "claude",
      runtimeProfileNames: ["Work"],
    });
  });

  test("respects XDG_DATA_HOME and OPENCODE_DB in OpenCode profile non-secret environment", async () => {
    const workDataHome = path.join(home, "opencode-work-data");
    const sources = await resolveUsageSourcesAsync({}, home, [
      profile({ id: "opencode", runtimeKind: "opencode", name: "OpenCode" }),
      profile({
        id: "opencode-work",
        runtimeKind: "opencode",
        name: "OpenCode Work",
        environment: [
          { name: "XDG_DATA_HOME", secret: false, value: workDataHome },
          { name: "OPENCODE_DB", secret: false, value: "work.db" },
        ],
      }),
    ]);

    expect(sources).toHaveLength(2);
    expect(sources[0]).toMatchObject({
      runtimeKind: "opencode",
      runtimeProfileNames: ["OpenCode"],
      directory: path.join(home, ".local", "share", "opencode"),
      databaseFile: null,
    });
    expect(sources[1]).toMatchObject({
      runtimeKind: "opencode",
      runtimeProfileNames: ["OpenCode Work"],
      directory: path.join(workDataHome, "opencode"),
      databaseFile: path.resolve(workDataHome, "opencode", "work.db"),
    });
  });
});
