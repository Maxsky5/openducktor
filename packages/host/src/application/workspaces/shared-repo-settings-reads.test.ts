import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DEFAULT_BRANCH_PREFIX,
  effectiveRepoConfigSchema,
  type RepoConfig,
  sharedSettingKey,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createRepositoryFilesAdapter } from "../../adapters/filesystem/repository-files-adapter";
import type { RepositoryFilesPort } from "../../ports/repository-files-port";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import {
  effectiveRepoConfigOf,
  readCheckoutSharedSettings,
  readRepoSettingsOf,
  requireShared,
} from "./shared-repo-settings-reads";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const checkout = async (settings: string) => {
  const repoPath = await realpath(await mkdtemp(path.join(tmpdir(), "odt-shared-reads-")));
  directories.push(repoPath);
  await writeFile(path.join(repoPath, ".openducktor.json"), settings);
  return repoPath;
};

const files = createRepositoryFilesAdapter();

/** The settings read of `config`, whose checkout is trusted when `trusted`. */
const readOf = (config: RepoConfig, trusted = true, repositoryFiles: RepositoryFilesPort = files) =>
  Effect.runPromise(
    readRepoSettingsOf(
      {
        files: repositoryFiles,
        checkouts: {
          readTrust: () =>
            Effect.succeed(
              trusted && config.checkouts[0]?.checkout
                ? { repoPath: config.checkouts[0].checkout.repoPath, commandsDigest: null }
                : null,
            ),
        },
      },
      config,
    ),
  );

/** A checkout whose settings file is invalid JSON, with `overrides` as local overrides. */
const brokenRead = async (overrides: string[] = []) =>
  readOf(
    repoConfigFixture({
      checkouts: [
        { runnerId: TEST_RUNNER_ID, checkout: { repoPath: await checkout("{ not json") } },
      ],
      sharedSettingOverrides: overrides,
    }),
  );

describe("readCheckoutSharedSettings", () => {
  test("each read gives the current file, and an invalid file keeps its text", async () => {
    const repoPath = await checkout('{"version":1,"branchPrefix":"team"}');
    const read = async () =>
      Effect.runPromise(
        readCheckoutSharedSettings(
          files.revisionOf,
          await Effect.runPromise(files.openCheckout(repoPath).pipe(Effect.result)),
        ),
      );
    expect((await read()).state).toMatchObject({
      state: "valid",
      values: { branchPrefix: "team" },
    });
    await writeFile(path.join(repoPath, ".openducktor.json"), '{"version":1,"branchPrefix":"new"}');
    expect((await read()).state).toMatchObject({ state: "valid", values: { branchPrefix: "new" } });
    await writeFile(path.join(repoPath, ".openducktor.json"), "{");
    expect((await read()).state).toMatchObject({
      state: "invalid",
      revision: expect.stringMatching(/^sha256:/u),
      text: "{",
      problem: { path: ".openducktor.json" },
    });
  });

  test("a checkout that the host cannot open is unreadable", async () => {
    const opened = await Effect.runPromise(
      files.openCheckout(path.join(tmpdir(), "odt-missing-checkout")).pipe(Effect.result),
    );
    const read = await Effect.runPromise(readCheckoutSharedSettings(files.revisionOf, opened));
    expect(read).toMatchObject({ state: { state: "unreadable" }, commands: { digest: null } });
  });
});

describe("readRepoSettingsOf", () => {
  test("a trusted checkout supplies the current file values", async () => {
    const repoPath = await checkout(JSON.stringify({ version: 1, worktreeCopyPaths: [".env"] }));
    const read = await readOf(
      repoConfigFixture({ checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }] }),
    );
    const config = await Effect.runPromise(requireShared(read, ["worktreeCopyPaths"]));
    expect(config.worktreeCopyPaths).toEqual([".env"]);
  });

  test("a checkout that is not trusted reads no file", async () => {
    let opens = 0;
    const countingFiles: RepositoryFilesPort = {
      ...files,
      openCheckout: (repoPath) =>
        Effect.suspend(() => {
          opens += 1;
          return files.openCheckout(repoPath);
        }),
    };
    const local = repoConfigFixture({ worktreeCopyPaths: ["local"] });
    const read = await readOf(local, false, countingFiles);
    const config = await Effect.runPromise(requireShared(read, ["worktreeCopyPaths"]));
    expect(config.worktreeCopyPaths).toEqual(["local"]);
    expect(opens).toBe(0);
  });

  test.each([
    ["a repository action", "repo-only", []],
    ["no action", null, [{ id: "dev", name: "Dev", command: "bun dev" }]],
  ])(
    "a checkout that is not trusted gives a valid default when the saved default is %s",
    async (_case, defaultActionId, items) => {
      const local = repoConfigFixture({
        actions: {
          items: items.map((item) => ({
            ...item,
            icon: "play" as const,
            runOnWorktreeCreate: false,
            waitBeforeAgentStart: false,
          })),
          defaultActionId,
        },
      });
      const config = effectiveRepoConfigOf({
        ...(await readOf(local, false)),
        inheritedModels: [],
      });
      expect(config.actions.defaultActionId).toBe(items[0]?.id ?? null);
      expect(effectiveRepoConfigSchema.safeParse(config).success).toBe(true);
    },
  );

  test("a broken trusted file does not fail the effective config of a client", async () => {
    const read = await brokenRead([sharedSettingKey({ name: "branchPrefix" })]);
    const config = effectiveRepoConfigOf({ ...read, inheritedModels: [] });
    expect(config.branchPrefix).toBe(DEFAULT_BRANCH_PREFIX);
    expect(config.blockedSharedSettings?.problem.message).toContain("is not valid JSON");
    expect(config.blockedSharedSettings?.names).toContain("actions");
    expect(config.blockedSharedSettings?.names).toContain("agentDefaults");
    expect(config.blockedSharedSettings?.names).not.toContain("branchPrefix");
  });
});

describe("requireShared", () => {
  test("a broken trusted file stops only the operations that need a blocked setting", async () => {
    const read = await brokenRead([sharedSettingKey({ name: "branchPrefix" })]);
    const error = await Effect.runPromise(
      Effect.flip(requireShared(read, ["worktreeCopyPaths", "branchPrefix"])),
    );
    expect(error.message).toContain(".openducktor.json is not valid JSON");
    expect(error.message).toContain("needs worktreeCopyPaths.");
    expect(error.message).toContain("set a local override for these settings");
    await expect(Effect.runPromise(requireShared(read, ["branchPrefix"]))).resolves.toMatchObject({
      branchPrefix: DEFAULT_BRANCH_PREFIX,
    });
    await expect(Effect.runPromise(requireShared(read, []))).resolves.toMatchObject({
      workspaceId: "repo",
    });
  });

  test("a local override of one entry keeps that entry usable", async () => {
    const read = await brokenRead([sharedSettingKey({ name: "agentDefaults", entry: "build" })]);
    await expect(
      Effect.runPromise(requireShared(read, [{ name: "agentDefaults", entry: "build" }])),
    ).resolves.toMatchObject({ workspaceId: "repo" });
    const error = await Effect.runPromise(
      Effect.flip(requireShared(read, [{ name: "agentDefaults", entry: "qa" }])),
    );
    expect(error.message).toContain("needs agentDefaults qa.");
  });

  test("a blocked whole keyed setting asks to fix the file or revoke trust", async () => {
    const read = await brokenRead([sharedSettingKey({ name: "agentDefaults", entry: "build" })]);
    const error = await Effect.runPromise(Effect.flip(requireShared(read, ["agentDefaults"])));
    expect(error.message).toContain("needs agentDefaults.");
    expect(error.message).toContain("fix the file or revoke trust under Runners");
    expect(error.message).not.toContain("set a local override");
  });

  test("an operation reads only the shared fields that it needs", async () => {
    const repoPath = await checkout(JSON.stringify({ version: 1 }));
    const read = await readOf(
      repoConfigFixture({ checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }] }),
    );
    const config = await Effect.runPromise(requireShared(read, ["actions"]));
    expect(config.actions.items).toEqual([]);
    expect(config.checkouts).toEqual(read.local.checkouts);
    // @ts-expect-error The operation did not name branchPrefix, so it cannot read it.
    expect(config.branchPrefix).toBeDefined();
  });
});
