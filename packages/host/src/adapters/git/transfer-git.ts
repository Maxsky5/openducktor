import { realpath } from "node:fs/promises";
import type { TransferGit } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { canonicalPathsEqual } from "../../domain/path-comparison";
import { resolveWorktreeRemovalPath } from "../filesystem/worktree-removal-path";
import { toHostOperationError } from "../../effect/host-errors";
import { type Bytes, git, lines, names, type Options, run } from "./transfer-git-command";
import { checkTransferContent } from "./transfer-git-content";
import { restore } from "./transfer-git-restore";
import { capture, pin, refs, snapshot, verify } from "./transfer-git-snapshot";
import { inspect, statIfPresent } from "./transfer-git-worktree";

const io = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({
    try: work,
    catch: (cause) => toHostOperationError(cause, "runner.transfer.git"),
  });
// index-pack exits as soon as it sees the trailer. Hold the last chunk until the
// runner signals EOF so Git cannot close stdin while the relay is still reading.
async function* packUntilEnd(input: Bytes): Bytes {
  let last: Uint8Array | undefined;
  for await (const chunk of input) {
    if (!chunk.length) continue;
    if (last) yield last;
    last = chunk;
  }
  if (last) yield last;
}

export const transferGit = {
  checkContent: (repo: string, state: TransferGit) => io(() => checkTransferContent(repo, state)),
  inspect: (dir: string, branchName?: string | null) => io(() => inspect(dir, branchName)),
  requireCheckout: (dir: string, repo: string) =>
    io(async () => {
      const common = async (cwd: string) =>
        realpath(await run(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]));
      if ((await common(dir)) !== (await common(repo)))
        throw new Error(
          "The folder " + dir + " does not belong to " + repo + ". Check the checkout.",
        );
    }),
  worktreeAbsent: (repo: string, dir: string) =>
    Effect.gen(function* () {
      if (yield* io(() => statIfPresent(dir))) return false;
      const canonical = yield* resolveWorktreeRemovalPath(dir);
      const entries = yield* io(async () =>
        names(await git(repo, ["worktree", "list", "--porcelain", "-z"])),
      );
      return !entries.some(
        (entry) =>
          entry.startsWith("worktree ") &&
          canonicalPathsEqual(
            entry.slice("worktree ".length),
            canonical,
            process.platform === "win32" ? "windows" : "posix",
          ),
      );
    }),
  requireAbsent: (dir: string) =>
    io(async () => {
      if (await statIfPresent(dir))
        throw new Error("The destination " + dir + " already exists. Move it before retrying.");
    }),
  fingerprint: (dir: string, moveId: string, name?: string) =>
    io(async () => (await snapshot(dir, moveId, name)).fingerprint),
  gitDir: (dir: string) => io(() => run(dir, ["rev-parse", "--absolute-git-dir"])),
  upstream: (dir: string, name: string) =>
    io(async () => {
      const [remote, ref] = (
        await run(dir, [
          "for-each-ref",
          "--format=%(upstream:remotename)%00%(upstream:remoteref)",
          "refs/heads/" + name,
        ])
      ).split("\0");
      if (!ref?.startsWith("refs/heads/")) return null;
      return { branch: ref.slice(11), ...(remote && remote !== "." && { remote }) };
    }),
  checkBranchName: (dir: string, name: string) =>
    io(() => run(dir, ["check-ref-format", "--branch", name])),
  assertAncestor: (dir: string, older: string, tip: string) =>
    io(async () => {
      await git(dir, ["merge-base", "--is-ancestor", older, tip]);
    }),
  tips: (dir: string) =>
    io(async () =>
      lines(
        await run(dir, ["for-each-ref", "--format=%(objectname)", "refs/heads", "refs/remotes"]),
      ),
    ),
  branches: (dir: string) =>
    io(async () =>
      lines(
        await run(dir, [
          "for-each-ref",
          "--format=%(objectname) %(refname:strip=2) %(tree) %(worktreepath)",
          "refs/heads",
        ]),
      ).map((row) => {
        const [tip, name, tree, ...rest] = row.split(" ");
        return {
          tip: tip!,
          name: name!,
          treeOid: tree!,
          worktreePath: rest.join(" ") || null,
          occupied: !!rest.join(" "),
        };
      }),
    ),
  capture: (dir: string, moveId: string, branchName?: string | null) =>
    io(() => capture(dir, moveId, branchName)),
  verify: (dir: string, moveId: string, expected: TransferGit) =>
    io(() => verify(dir, moveId, expected)),
  send: async (
    dir: string,
    state: TransferGit,
    tips: string[],
    output: NonNullable<Options["output"]>,
    signal: AbortSignal,
  ) => {
    const have = tips.length
      ? lines(
          await run(dir, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], {
            input: tips.join("\n") + "\n",
          }),
        )
          .filter((s) => s.endsWith(" commit"))
          .map((s) => "^" + s.split(" ")[0])
      : [];
    await git(dir, ["pack-objects", "--stdout", "--revs"], {
      input:
        [state.worktreeCommit, ...(state.branch ? [state.branch.tip] : []), ...have].join("\n") +
        "\n",
      output,
      signal,
    });
  },
  receive: async (
    dir: string,
    moveId: string,
    state: TransferGit,
    input: Bytes,
    signal: AbortSignal,
  ) => {
    await git(dir, ["index-pack", "--stdin", "--strict"], { input: packUntilEnd(input), signal });
    const parents = await run(dir, ["show", "-s", "--format=%P", state.worktreeCommit]);
    if (
      parents !== state.head + " " + state.indexCommit ||
      (await run(dir, ["show", "-s", "--format=%P", state.indexCommit])) !== state.head
    )
      throw new Error("Invalid transfer commit parents.");
    await pin(dir, moveId, state);
  },
  restoreBranch: (dir: string, name: string, tip: string, previous: string) =>
    io(async () => {
      await git(dir, ["update-ref", `refs/heads/${name}`, tip, previous]);
    }),
  branch: (dir: string, name: string, tip: string | null, previous: string | null) =>
    io(async () => {
      await git(dir, ["check-ref-format", "--branch", name]);
      if (tip && previous) await git(dir, ["merge-base", "--is-ancestor", previous, tip]);
      await git(dir, [
        "update-ref",
        `refs/heads/${name}`,
        tip ?? "0".repeat(previous!.length),
        previous ?? "0".repeat(tip!.length),
      ]);
    }),
  create: (repo: string, dir: string, head: string, branch: string | null) =>
    io(async () => {
      if (await statIfPresent(dir)) throw new Error(`Destination already exists: ${dir}`);
      await git(repo, ["worktree", "add", ...(branch ? [] : ["--detach"]), dir, branch ?? head]);
      if ((await inspect(dir)).head !== head)
        throw new Error("The new worktree has a different HEAD.");
      return run(dir, ["rev-parse", "--absolute-git-dir"]);
    }),
  restore: (dir: string, state: TransferGit) => io(() => restore(dir, state)),
  remove: (repo: string, dir: string, gitDir: string) =>
    io(async () => {
      if (
        (await realpath(repo)) === (await realpath(dir)) ||
        (await run(dir, ["rev-parse", "--absolute-git-dir"])) !== gitDir
      )
        throw new Error(`Worktree identity changed: ${dir}`);
      await git(repo, ["worktree", "remove", "--force", dir]);
    }),
  clear: (repo: string, moveId: string) =>
    io(async () => {
      const rows = lines(
        await run(repo, [
          "for-each-ref",
          "--format=delete %(refname) %(objectname)",
          refs(moveId) + "/",
        ]),
      );
      if (rows.length)
        await git(repo, ["update-ref", "--stdin"], { input: rows.join("\n") + "\n" });
    }),
};
