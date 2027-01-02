import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import { NO_PROJECT_WORKSPACE_ID } from "@openducktor/contracts";
import { createMachinePaths } from "../../../adapters/filesystem/machine-paths-adapter";
import { createRunnerStoreFixture } from "../../../adapters/sqlite/runner-store/sqlite-runner-store-test-support";
import { createTransferCleanupStore } from "../../../adapters/sqlite/runner-store/sqlite-transfer-cleanup";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { createRunnerStoreTestPorts } from "../../../test-support/runner-store-test-doubles";
import { relayTransferItem } from "./transfer-relay";

const run = Effect.runPromise;
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

/** A runner with a real data folder and a real cleanup store. Its Git port fails each call. */
const openMachine = async () => {
  const fixture = await createRunnerStoreFixture();
  const transfers = createTransferCleanupStore(fixture.store);
  const link = await openRunnerCoreLink({
    paths: createMachinePaths(fixture.configRoot),
    store: createRunnerStoreTestPorts({ transfers }),
  });
  closing.push(async () => {
    link.close();
    await fixture.cleanup();
  });
  return { link, transfers, dataFolder: fixture.configRoot };
};

const startMove = async () => {
  const source = await openMachine();
  const target = await openMachine();
  const owner = {
    workspaceId: NO_PROJECT_WORKSPACE_ID,
    kind: "workspace_session",
    sessionId: "session-1",
  } as const;
  const moveId = crypto.randomUUID();
  const from = { ...owner, moveId, side: "source" } as const;
  const to = { ...owner, moveId, side: "target" } as const;
  const { workingDirectory } = await run(
    source.link.runner.invoke("sessionFolders.create", { folderName: "session-1" }),
  );
  await mkdir(join(workingDirectory, "src"));
  await writeFile(join(workingDirectory, "src", "main.ts"), "export {};");
  const sourceTarget = {
    kind: "session_folder",
    workingDirectory,
    folderState: "present",
  } as const;
  const inspectTarget = () =>
    run(
      target.link.runner.invoke("transfer.inspect", {
        ...owner,
        side: "target",
        branch: null,
        sessions: [],
        profileIds: [],
        folderName: "moved",
      }),
    );
  const prepare = () =>
    run(
      target.link.runner.invoke("transfer.prepareFolder", {
        ...to,
        folderName: "moved",
        profiles: [],
      }),
    );
  const copy = async (keepsFolder = false) => {
    const { fingerprint } = await run(
      source.link.runner.invoke("transfer.captureFolder", {
        ...from,
        sourceTarget,
        sessions: [],
        keepsFolder,
      }),
    );
    const prepared = await prepare();
    await run(
      relayTransferItem(owner, moveId, source.link, target.link, { kind: "folder", fingerprint }),
    );
    return prepared.workingDirectory;
  };
  return {
    source,
    target,
    owner,
    from,
    to,
    workingDirectory,
    sourceTarget,
    inspectTarget,
    prepare,
    copy,
  };
};

test("a committed folder move copies each file, and removes the source folder after the answer of the server", async () => {
  const move = await startMove();
  const { source, target, from, to, workingDirectory } = move;
  const inspection = await run(
    source.link.runner.invoke("transfer.inspect", {
      ...move.owner,
      side: "source",
      branch: null,
      sessions: [],
      profileIds: [],
      sourceTarget: move.sourceTarget,
    }),
  );
  expect(inspection).toMatchObject({ directory: workingDirectory, branch: null, issues: [] });
  const planned = await move.inspectTarget();
  const copied = await move.copy();
  expect(copied).toBe(planned.directory);
  expect(await readFile(join(copied, "src", "main.ts"), "utf8")).toBe("export {};");
  await run(target.link.runner.invoke("transfer.ready", to));
  await run(source.link.runner.invoke("transfer.ready", from));

  const decision = "committed" as const;
  expect(await run(target.link.runner.invoke("transfer.settle", { ...to, decision }))).toEqual({
    remaining: [],
  });
  const question = await run(source.link.runner.invoke("transfer.settle", { ...from, decision }));
  expect(question.requiresRemoval).toEqual({
    directory: workingDirectory,
    branch: null,
    worktree: false,
    folder: true,
  });
  expect(existsSync(workingDirectory)).toBe(true);
  const settled = await run(
    source.link.runner.invoke("transfer.settle", {
      ...from,
      decision,
      folder: { directory: workingDirectory, action: "remove" },
    }),
  );
  expect(settled).toEqual({ remaining: [] });
  expect(existsSync(workingDirectory)).toBe(false);
  expect(existsSync(copied)).toBe(true);
  expect(await run(source.transfers.read(from))).toBeNull();
  expect(await run(target.transfers.read(to))).toBeNull();
});

test("a folder that the review keeps stays, and the cleanup asks for no decision", async () => {
  const { source, target, from, to, workingDirectory, copy } = await startMove();
  const copied = await copy(true);
  const decision = "committed" as const;
  for (const [link, scope] of [
    [target.link, to],
    [source.link, from],
  ] as const)
    expect(await run(link.runner.invoke("transfer.settle", { ...scope, decision }))).toEqual({
      remaining: [],
    });
  for (const folder of [workingDirectory, copied])
    expect(await readFile(join(folder, "src", "main.ts"), "utf8")).toBe("export {};");
  expect(await run(source.transfers.read(from))).toBeNull();
});

test.skipIf(process.platform === "win32")(
  "a source folder that stays on disk names the folder and the next action",
  async () => {
    const { source, from, workingDirectory, copy } = await startMove();
    await copy();
    const settle = () =>
      run(
        source.link.runner.invoke("transfer.settle", {
          ...from,
          decision: "committed",
          folder: { directory: workingDirectory, action: "remove" },
        }),
      );
    const folders = dirname(workingDirectory);
    await chmod(folders, 0o555);
    try {
      expect(await settle()).toEqual({
        remaining: ["folder"],
        failure: {
          message: `Could not delete the session folder ${workingDirectory}. Close the programs that use it and check that you can delete it, then retry the cleanup.`,
        },
      });
    } finally {
      await chmod(folders, 0o755);
    }
    expect(await settle()).toEqual({ remaining: [] });
    expect(existsSync(workingDirectory)).toBe(false);
  },
);

test.each(["cancelled", "failed"] as const)(
  "a %s folder move removes the copy and keeps the source folder",
  async (decision) => {
    const { source, target, from, to, workingDirectory, copy } = await startMove();
    const copied = await copy();
    for (const [link, scope] of [
      [target.link, to],
      [source.link, from],
    ] as const)
      expect(await run(link.runner.invoke("transfer.settle", { ...scope, decision }))).toEqual({
        remaining: [],
      });
    expect(existsSync(copied)).toBe(false);
    expect(await readFile(join(workingDirectory, "src", "main.ts"), "utf8")).toBe("export {};");
  },
);

test("an edit during the move stops it before the commit", async () => {
  const { source, from, workingDirectory, copy } = await startMove();
  await copy();
  await writeFile(join(workingDirectory, "src", "main.ts"), "export const later = 1;");
  await expect(run(source.link.runner.invoke("transfer.ready", from))).rejects.toThrow(
    "changed during the move",
  );
});

test("a destination in a Git repository is a review issue, and the move creates nothing there", async () => {
  const { target, to, inspectTarget, prepare } = await startMove();
  await mkdir(join(target.dataFolder, ".git"));
  const inspection = await inspectTarget();
  expect(inspection.issues[0]?.message).toContain("is in a Git repository");
  await expect(prepare()).rejects.toThrow("is in a Git repository");
  expect(existsSync(join(target.dataFolder, "session-folders"))).toBe(false);
  expect(
    await run(target.link.runner.invoke("transfer.settle", { ...to, decision: "failed" })),
  ).toEqual({ remaining: [] });
});

test("an existing destination folder stops the move and keeps its files", async () => {
  const { target, to, inspectTarget, prepare } = await startMove();
  const existing = join(target.dataFolder, "session-folders", "moved");
  await mkdir(existing, { recursive: true });
  await writeFile(join(existing, "mine.txt"), "mine");
  await expect(inspectTarget()).rejects.toThrow("already exists");
  await expect(prepare()).rejects.toThrow();
  const settled = await run(
    target.link.runner.invoke("transfer.settle", { ...to, decision: "failed" }),
  );
  expect(settled.failure?.message).toContain("Move its files away");
  expect(await readFile(join(existing, "mine.txt"), "utf8")).toBe("mine");
});
