import { createTestLiveStateService } from "../../../test-support/live-state-service";
import { testRunnerLiveDeps } from "../../../test-support/runner-live-deps";
import { createAgentSessionRuntimeAdapterTestDouble } from "../../../test-support/service-test-doubles";
import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { createRunnerBrowserTestDouble } from "../../../test-support/runner-machine-test-ports";
import { mkdir, realpath, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { createRunnerStoreFixture } from "../../../adapters/sqlite/runner-store/sqlite-runner-store-test-support";
import { createTransferCleanupStore } from "../../../adapters/sqlite/runner-store/sqlite-transfer-cleanup";
import {
  createRunnerStoreTestPorts,
  createWorkspaceCheckoutsTestDouble,
} from "../../../test-support/runner-store-test-doubles";
import { createMachinePathsTestDouble } from "../../../test-support/worktree-bases";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { runPreparation } from "../../../adapters/runner-link/server-side/remote-worktree-start";
import { toHostOperationError } from "../../../effect/host-errors";
import { relayTransferItem } from "./transfer-relay";
const owner = { workspaceId: "repo", kind: "task", taskId: "t1" } as const;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
async function machine() {
  const fixture = await createRunnerStoreFixture();
  const base = await realpath(fixture.configRoot);
  const repoPath = join(base, "repo");
  const rejected: string[] = [];
  const adapter = createAgentSessionRuntimeAdapterTestDouble(
    { runtimeId: "test", runtimeKind: "opencode", runtimeProfileId: "opencode" },
    {
      sessionTransfer: {
        sessionDirectory: async () => null,
        tree: async () => {
          throw new Error("No imported session");
        },
        exportSession: async () => {
          throw new Error("No imported session");
        },
        removeSession: async () => {
          throw new Error("Do not remove an unverified session");
        },
        importSession: async (target, bytes) => {
          for await (const chunk of bytes) rejected.push(Buffer.from(chunk).toString());
          throw new Error("Message ID conflict for " + target.externalSessionId);
        },
      },
    },
  );
  const transfers = createTransferCleanupStore(fixture.store);
  const link = await openRunnerCoreLink(
    {
      browser: createRunnerBrowserTestDouble({ configRoot: base }),
      paths: createMachinePathsTestDouble({ defaultWorktreeBasePath: () => base, join }),
      store: createRunnerStoreTestPorts({
        transfers,
        checkouts: createWorkspaceCheckoutsTestDouble([
          { workspaceId: "repo", repoPath, worktreeBasePath: null },
        ]),
      }),
    },
    () => {
      const deps = testRunnerLiveDeps({
        live: createTestLiveStateService(),
        resolveSessionProfileId: () => Effect.succeed("opencode"),
      });
      return {
        ...deps,
        adapterRegistry: {
          ...deps.adapterRegistry,
          resolveForScope: () => Effect.succeed(adapter),
        },
      };
    },
  );
  return {
    transfers,
    rejected,
    base,
    repoPath,
    link,
    dir: join(base, "t1"),
    close: async () => {
      link.close();
      await fixture.cleanup();
    },
  };
}
type Machine = Awaited<ReturnType<typeof machine>>;
async function move(a: Machine, b: Machine, decision: "committed" | "cancelled" | "failed") {
  const moveId = crypto.randomUUID();
  const from = { ...owner, moveId, side: "source" as const };
  const to = { ...owner, moveId, side: "target" as const };
  const source = a.link.runner,
    target = b.link.runner;
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const inspection = yield* source.invoke("transfer.inspect", {
          ...owner,
          side: "source",
          branch: null,
          branchPrefix: "odt",
          protectedBranch: "main",
          sessions: [],
          profileIds: [],
        });
        expect(inspection.branch?.name).toBe("odt/t1");
        const dest = yield* target.invoke("transfer.inspect", {
          ...owner,
          side: "target",
          branch: inspection.branch,
          sessions: [],
          profileIds: [],
          plannedBranch: "odt/t1",
        });
        const worktree = {
          source: "task" as const,
          sourceDirectory: inspection.directory,
          sourceBranch: "odt/t1",
          targetDirectory: dest.directory,
          destinationBranch: decision === "cancelled" ? "odt/move-chat" : "odt/t1",
          removeSourceWorktree: true,
          comparison: null,
        };
        const snapshot = yield* source.invoke("transfer.capture", {
          ...from,
          tips: dest.tips,
          sessions: [],
          worktree,
        });
        yield* relayTransferItem(owner, moveId, a.link, b.link, { kind: "pack", git: snapshot });
        const prepare = runPreparation(target, "transfer.prepare", (onEvent) =>
          target
            .invoke(
              "transfer.prepare",
              {
                ...to,
                repoPath: b.repoPath,
                worktree,
                copyPaths: [],
                profiles: [
                  { kind: "opencode", sourceProfileId: "opencode", targetProfileId: "opencode" },
                ],
                actions: { items: [], defaultActionId: null },
              },
              { onEvent },
            )
            .pipe(Effect.mapError((e) => toHostOperationError(e, "transfer.prepare"))),
        );
        if (decision === "failed") {
          const error = yield* Effect.flip(prepare);
          expect(error.message).toContain("video.bin");
          expect((yield* target.invoke("transfer.settle", { ...to, decision })).remaining).toEqual(
            [],
          );
          expect(
            (yield* source.invoke("transfer.settle", { ...from, decision })).remaining,
          ).toEqual([]);
          return;
        }
        yield* prepare;
        if (decision === "cancelled") {
          const rejected = yield* Effect.result(
            b.link.exchange(
              {
                ...to,
                purpose: "runner_transfer",
                direction: "write",
                item: {
                  kind: "native",
                  session: {
                    kind: "opencode",
                    profileId: "opencode",
                    id: "session",
                    parentId: null,
                  },
                  digest: "a".repeat(64),
                },
              },
              async (channel) => {
                await channel.write(Buffer.from("history"));
              },
            ),
          );
          expect(rejected._tag).toBe("Failure");
          expect(b.rejected.join("")).toBe("history");
          expect((yield* b.transfers.reservedSessionIds()).has("session")).toBe(true);
          const plan = (yield* b.transfers.read(to))!;
          const key = { kind: "preview" as const, id: crypto.randomUUID() };
          const folder = join(b.base, "session-html-previews", owner.workspaceId);
          const localName = join(folder, key.id + ".html");
          plan.pending.unshift({
            state: "intent",
            item: { kind: "file", key, localName, digest: null },
          });
          yield* b.transfers.save(to, plan);
          yield* Effect.promise(async () => {
            await mkdir(folder, { recursive: true });
            await writeFile(localName, "foreign");
          });
          const blocked = yield* target.invoke("transfer.settle", { ...to, decision });
          expect(blocked.failure?.message).toContain(key.id);
          yield* Effect.promise(async () => {
            expect(await readFile(localName, "utf8")).toBe("foreign");
            await rename(localName, localName + ".saved");
          });
          const retry = yield* target.invoke("transfer.settle", { ...to, decision });
          expect(retry.requiresRemoval?.branch).toBe(worktree.destinationBranch);
          expect((yield* b.transfers.reservedSessionIds()).has("session")).toBe(false);
        } else yield* target.invoke("transfer.ready", to);
        yield* source.invoke("transfer.ready", from);
        expect(git(b.dir, "branch", "--show-current")).toBe(worktree.destinationBranch);
        const removal = {
          directory: b.dir,
          stage: "remove" as const,
          repoPath: b.repoPath,
          beforeWorktreeRemoval: [],
          protectedBranch: decision === "cancelled" ? worktree.sourceBranch : "main",
        };
        if (decision === "cancelled") {
          const protectedResult = yield* target.invoke("transfer.settle", {
            ...to,
            decision,
            removal: { ...removal, protectedBranch: worktree.destinationBranch },
          });
          expect(protectedResult.failure?.message).toContain("protected branch");
          git(b.dir, "switch", "--detach", "-q");
          const changed = yield* target.invoke("transfer.settle", { ...to, decision, removal });
          expect(changed.failure?.message).toContain("target worktree changed");
          git(b.dir, "switch", "-q", worktree.destinationBranch);
        }
        const settled = yield* target.invoke("transfer.settle", { ...to, decision, removal });
        expect(settled.remaining).toEqual([]);
        yield* source.invoke("transfer.settle", {
          ...from,
          decision,
          removal: {
            directory: a.dir,
            stage: "remove",
            repoPath: a.repoPath,
            beforeWorktreeRemoval: [],
            protectedBranch: "main",
          },
        });
      }),
    ),
  );
  const kept = decision === "committed" ? b : a,
    removed = kept === a ? b : a;
  expect(await readFile(join(kept.dir, "file"), "utf8")).toBe("unsaved");
  expect(existsSync(removed.dir)).toBe(false);
  expect(git(removed.repoPath, "branch", "--list", "odt/*")).toBe("");
  for (const runner of [a, b]) expect(git(runner.repoPath, "for-each-ref", "refs/odt")).toBe("");
}
function initialize(a: Machine) {
  git(a.base, "init", "-q", "-b", "main", a.repoPath);
  git(
    a.repoPath,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.org",
    "commit",
    "-qm",
    "init",
    "--allow-empty",
  );
}
async function initializeMove(a: Machine, b: Machine) {
  initialize(a);
  git(b.base, "clone", "--no-local", "-q", a.repoPath, b.repoPath);
  git(a.repoPath, "worktree", "add", "-q", "-b", "odt/t1", a.dir);
  await writeFile(join(a.dir, "file"), "unsaved");
}

test("a cancelled transfer and a round trip through two runner links leave only the owner's worktree and branch", async () => {
  const a = await machine(),
    b = await machine();
  try {
    await initializeMove(a, b);
    await move(a, b, "cancelled");
    await move(a, b, "committed");
    await move(b, a, "committed");
  } finally {
    await a.close();
    await b.close();
  }
}, 30000);

test("missing staged LFS content fails preparation and leaves the source intact", async () => {
  const a = await machine(),
    b = await machine();
  try {
    await initializeMove(a, b);
    const pointer =
      "version https://git-lfs.github.com/spec/v1\noid sha256:" + "a".repeat(64) + "\nsize 10";
    await writeFile(join(a.dir, "video.bin"), pointer + "\n");
    git(a.dir, "add", "video.bin");
    await writeFile(join(a.dir, "video.bin"), "later edit");
    await move(a, b, "failed");
    expect(git(a.dir, "show", ":video.bin")).toBe(pointer);
    expect(await readFile(join(a.dir, "video.bin"), "utf8")).toBe("later edit");
  } finally {
    await a.close();
    await b.close();
  }
}, 30000);

test("retry reconciles failed Git creation only after the prior state is verified", async () => {
  const runner = await machine();
  const { repoPath, dir, transfers, link } = runner;
  const run = Effect.runPromise;
  const scope = {
    ...owner,
    moveId: crypto.randomUUID(),
    side: "target" as const,
    decision: "failed" as const,
  };
  const settle = () => run(link.runner.invoke("transfer.settle", scope));
  try {
    initialize(runner);
    const head = git(repoPath, "rev-parse", "HEAD");
    const name = "odt/t1";
    const branch = {
      kind: "branch" as const,
      name,
      expectedTip: head,
      previousTip: null,
      previouslyClaimed: false,
    };
    const plan = { repoPath, worktreePath: dir, git: null, terminalIds: [] };
    await run(transfers.save(scope, { ...plan, pending: [{ state: "intent", item: branch }] }));
    git(repoPath, "branch", name);
    expect((await settle()).failure?.message).toContain(name);
    expect(git(repoPath, "rev-parse", name)).toBe(head);
    git(repoPath, "branch", "-m", name, "saved");
    expect(await settle()).toEqual({ remaining: [] });
    expect(await run(transfers.read(scope))).toBeNull();

    await run(
      transfers.save(scope, {
        ...plan,
        pending: [{ state: "intent", item: { ...branch, name: "saved", previousTip: head } }],
      }),
    );
    expect(await settle()).toEqual({ remaining: [] });
    expect(git(repoPath, "rev-parse", "saved")).toBe(head);

    git(repoPath, "branch", name);
    await run(
      transfers.save(scope, {
        ...plan,
        pending: [
          { state: "intent", item: { kind: "worktree", gitDir: null } },
          { state: "owned", item: branch },
        ],
      }),
    );
    git(repoPath, "worktree", "add", "--detach", "-q", dir);
    await rename(dir, dir + "-saved");
    expect((await settle()).failure?.message).toContain("git worktree list");
    expect(git(repoPath, "rev-parse", name)).toBe(head);
    await rename(dir + "-saved", dir);
    git(repoPath, "worktree", "move", dir, dir + "-saved");
    expect((await settle()).requiresRemoval).toEqual({
      directory: dir,
      branch: name,
      worktree: false,
    });
    const result = await run(
      link.runner.invoke("transfer.settle", {
        ...scope,
        removal: {
          directory: dir,
          stage: "remove",
          repoPath,
          protectedBranch: "main",
          beforeWorktreeRemoval: [],
        },
      }),
    );
    expect(result.remaining).toEqual([]);
    expect(git(repoPath, "branch", "--list", name)).toBe("");
    expect(git(dir + "-saved", "rev-parse", "HEAD")).toBe(head);
    expect(await run(transfers.read(scope))).toBeNull();
  } finally {
    await runner.close();
  }
});
