import { Buffer } from "node:buffer";
import {
  readPublicationTarget,
  inspectPublication,
  pushBoundPublication,
} from "../../infrastructure/git/git-publication";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { Effect } from "effect";
import { createSerialGate } from "../../effect/serial-gate";
import {
  readRebasingBranch,
  resolveTrackedUpstreamReference,
  resolveUpstreamTargetConfigForBranch,
} from "../../infrastructure/git/git-upstream";
import { HostOperationError, toHostOperationError } from "../../effect/host-errors";
import { readFileTreeContext } from "../../infrastructure/git/git-file-tree-context";
import { createGitReadCapture } from "../../infrastructure/git/git-read-capture";
import type { GitReadContext, GitCurrentBranch } from "@openducktor/contracts";
import type { GitFileStatus, GitChangedFile, GitPortError } from "../../ports/git-port";
import { loadChangedFiles } from "../../infrastructure/git/git-changed-files";
import {
  combineOutput,
  createDefaultGitRunner,
  type GitCommandRunner,
  type ResolveGitCommand,
  referenceExists,
  runGit,
  runGitAllowFailure,
} from "../../infrastructure/git/git-command-runner";
import { readBranchRefs } from "../../infrastructure/git/git-branch-refs";
import { readFilePatch } from "../../infrastructure/git/git-file-patch";
import { createGitCliLocalChangeMethods } from "./git-cli-local-change-methods";
import { createGitCliCheckoutMethods } from "./git-cli-checkout-methods";
import {
  isAncestor,
  isBranchIncluded,
  isMergeIncluded,
  fastForward,
  mergeBranch,
  suggestedSquashCommitMessage,
  switchBranch,
} from "../../infrastructure/git/git-merge";
import { createGitMergeDetectionMethods } from "../../infrastructure/git/git-merge-detection";
import { createGitBranchUpdateMethods } from "../../infrastructure/git/git-branch-update";
import { createGitCloneMethods } from "../../infrastructure/git/git-clone";
import {
  createGitRemoteFetchMethods,
  readNoPromptEnvironment,
} from "../../infrastructure/git/git-remote-fetch";
import { restoreWorktreeToReference } from "../../infrastructure/git/git-reset";
import {
  getCurrentBranchUnchecked,
  getStatusUnchecked,
  listBranchesUnchecked,
  nonEmptyLines,
  readLocalChangesStatusPorcelain,
} from "../../infrastructure/git/git-status";
import {
  abortConflict,
  commitAll,
  pullBranch,
  rebaseAbort,
  rebaseBranch,
} from "../../infrastructure/git/git-branch-sync";
import { pushBranch, resolveFetchRemotes } from "../../infrastructure/git/git-remote-sync";
import {
  createWorktree,
  deleteLocalBranch,
  removeWorktree,
  restoreDeletedBranch,
} from "../../infrastructure/git/git-worktree";
import { configureBranchUpstream } from "../../infrastructure/git/git-branch-upstream";
import { deleteOwnedReference } from "../../infrastructure/git/git-refs";
import { buildWorktreeStatusData } from "../../infrastructure/git/git-worktree-status";
import type * as Git from "../../ports/git-port";

export type CreateGitCliAdapterInput = (
  | { resolveCommand?: never; runner: GitCommandRunner }
  | { resolveCommand: ResolveGitCommand; runner?: never }
) & {
  readEnv?: () => NodeJS.ProcessEnv;
};

const FILE_LIST_ARGS = ["ls-files", "-t", "-s", "-co", "-k", "--exclude-standard", "-z", "--"];

const parseMaterializedGitFiles = (
  output: string,
): Effect.Effect<Git.GitFileListEntry[], HostOperationError<{ entry: string }>> =>
  Effect.gen(function* () {
    const filesByPath = new Map<string, Git.GitFileListEntry>();
    for (const entry of output.split("\0")) {
      if (entry.length === 0) {
        continue;
      }
      if (entry.length < 3 || entry[1] !== " ") {
        return yield* Effect.fail(
          new HostOperationError({
            operation: "git.listFiles",
            message: "Git returned an invalid tagged file entry.",
            details: { entry },
          }),
        );
      }
      const tag = entry[0];
      if (tag === "S") {
        continue;
      }
      if (tag === "K" || tag === "?") {
        const isDirectory = entry.endsWith("/");
        const path = entry.slice(2, isDirectory ? -1 : undefined);
        const worktreeKind = isDirectory ? "directory" : "file";
        filesByPath.set(
          path,
          tag === "K"
            ? { kind: filesByPath.get(path)?.kind ?? worktreeKind, path, worktreeKind }
            : { kind: worktreeKind, path },
        );
        continue;
      }
      const stagedEntry = /^(\d{6}) [0-9a-f]+ \d\t(.+)$/su.exec(entry.slice(2));
      if (!stagedEntry) {
        return yield* Effect.fail(
          new HostOperationError({
            operation: "git.listFiles",
            message: "Git returned an invalid staged file entry.",
            details: { entry },
          }),
        );
      }
      const path = stagedEntry[2]!;
      const worktreeKind = filesByPath.get(path)?.worktreeKind;
      const listedFile: Git.GitFileListEntry = {
        kind: stagedEntry[1] === "160000" ? "directory" : "file",
        path,
      };
      if (worktreeKind) {
        listedFile.worktreeKind = worktreeKind;
      }
      filesByPath.set(path, listedFile);
    }
    return [...filesByPath.values()];
  });

export const createGitCliAdapter = (input: CreateGitCliAdapterInput): Git.MachineGitPort => {
  const readEnv = input.readEnv ?? (() => process.env);
  const runner =
    input.runner ?? createDefaultGitRunner(readEnv, { resolveCommand: input.resolveCommand });

  const captureStatus = createGitReadCapture<GitFileStatus[]>();
  const captureBranch = createGitReadCapture<GitCurrentBranch>();
  const captureChanges = createGitReadCapture<GitChangedFile[]>();
  const captureStatusOutput = createGitReadCapture<string>();
  const captureIdentityCache = createGitReadCapture<string>();
  const checkouts = createGitCliCheckoutMethods(runner);
  // Concurrent branch upstream writes in the same repository contend on `.git/config.lock`.
  const upstreamConfigWrites = createSerialGate();
  // Concurrent `git worktree add`/`remove` in the same repository race on `.git/worktrees/*`.
  const worktreeMutations = createSerialGate();
  const captureIdentity = (dir: string, context: GitReadContext) =>
    captureIdentityCache(
      dir,
      context,
      runGit(runner, dir, ["rev-parse", "--absolute-git-dir"]).pipe(
        Effect.flatMap((output) =>
          Effect.tryPromise({
            try: () => realpath(output.trim()),
            catch: (cause) => toHostOperationError(cause, "git.readContext"),
          }),
        ),
      ),
    );
  // One refresh ID shares one read of each kind for the same repository.
  const captured =
    <A>(
      capture: ReturnType<typeof createGitReadCapture<A>>,
      read: (dir: string) => Effect.Effect<A, GitPortError>,
    ) =>
    (dir: string, context?: GitReadContext) =>
      context
        ? Effect.flatMap(captureIdentity(dir, context), (id) => capture(id, context, read(dir)))
        : read(dir);
  const status = captured(captureStatus, (dir) => getStatusUnchecked(runner, dir));
  const branch = captured(captureBranch, (dir) => getCurrentBranchUnchecked(runner, dir));
  const statusOutput = captured(captureStatusOutput, (dir) =>
    readLocalChangesStatusPorcelain(runner, dir),
  );
  const trackingBranch = (dir: string) =>
    Effect.gen(function* () {
      const branch = yield* getCurrentBranchUnchecked(runner, dir);
      // A rebase detaches HEAD. The upstream of the branch that it rewrites still applies.
      return branch.detached ? yield* readRebasingBranch(runner, dir) : branch.name;
    });
  return {
    releaseReadCaptures: () =>
      Effect.sync(() => {
        captureStatus.clear();
        captureBranch.clear();
        captureChanges.clear();
        captureStatusOutput.clear();
        captureIdentityCache.clear();
        checkouts.clear();
      }),
    getFileTreeContext: (dir, target) => readFileTreeContext(runner, dir, target),
    listFileRegions(dir, regions) {
      return Effect.gen(function* () {
        const files = new Map<string, Git.GitFileListEntry>();
        for (const args of regionCommands(regions)) {
          const output = yield* runGit(runner, dir, args);
          const batch = yield* parseMaterializedGitFiles(output);
          for (const file of batch) files.set(file.path, file);
        }
        return [...files.values()];
      });
    },
    listTrackedPaths(repoPath, paths) {
      return Effect.gen(function* () {
        const root = yield* Effect.tryPromise({
          try: () => realpath(repoPath),
          catch: (cause) => toHostOperationError(cause, "git.listTrackedPaths"),
        });
        const inside = paths.flatMap((path) => {
          const relation = relative(root, path);
          return relation === "" || relation.startsWith("..") || isAbsolute(relation)
            ? []
            : [{ path, relation: relation.split(sep).join("/") }];
        });
        if (inside.length === 0) return [];
        const output = yield* runGit(runner, repoPath, [
          "--literal-pathspecs",
          "ls-files",
          "-z",
          "--full-name",
          "--",
          ...inside.map(({ relation }) => relation),
        ]);
        const files = output.split("\0").filter((file) => file.length > 0);
        return inside
          .filter(({ relation }) =>
            files.some((file) => file === relation || file.startsWith(`${relation}/`)),
          )
          .map(({ path }) => path);
      });
    },
    ...checkouts.methods,
    getTrackedUpstreamReference(workingDir) {
      return Effect.gen(function* () {
        const name = yield* trackingBranch(workingDir);
        const reference = yield* resolveTrackedUpstreamReference(runner, workingDir, name);
        return reference ?? null;
      });
    },
    getTrackedUpstreamTarget(workingDir) {
      return Effect.gen(function* () {
        const name = yield* trackingBranch(workingDir);
        const [reference, config] = yield* Effect.all(
          [
            resolveTrackedUpstreamReference(runner, workingDir, name),
            resolveUpstreamTargetConfigForBranch(runner, workingDir, name),
          ],
          { concurrency: 2 },
        );
        return {
          reference: reference ?? null,
          remote: config?.remote ?? null,
          mergeRef: config?.mergeRef ?? null,
        };
      });
    },
    getTrackingBranch(workingDir) {
      return trackingBranch(workingDir).pipe(Effect.map((name) => name ?? null));
    },
    referenceExists(workingDir, reference) {
      return referenceExists(runner, workingDir, reference);
    },
    listRemoteNames(workingDirectory) {
      return runGit(runner, workingDirectory, ["remote"]).pipe(Effect.map(nonEmptyLines));
    },
    listRemotes(workingDirectory) {
      return Effect.gen(function* () {
        const remoteNames = nonEmptyLines(yield* runGit(runner, workingDirectory, ["remote"]));
        const remotes: Git.GitRemote[] = [];

        for (const name of remoteNames) {
          const result = yield* runGitAllowFailure(runner, workingDirectory, [
            "remote",
            "get-url",
            name,
          ]);
          const url = result.stdout.trim();
          if (result.ok && url) {
            remotes.push({ name, url });
          }
        }

        return remotes;
      });
    },
    listRemoteEndpoints(workingDirectory) {
      return Effect.gen(function* () {
        const remoteNames = nonEmptyLines(yield* runGit(runner, workingDirectory, ["remote"]));
        const remotes: Git.GitRemoteEndpoint[] = [];
        for (const name of remoteNames) {
          const fetchUrls = nonEmptyLines(
            yield* runGit(runner, workingDirectory, ["remote", "get-url", "--all", name]),
          );
          const pushUrls = nonEmptyLines(
            yield* runGit(runner, workingDirectory, ["remote", "get-url", "--push", "--all", name]),
          );
          if (fetchUrls.length === 0 || pushUrls.length === 0) {
            return yield* Effect.fail(
              new HostOperationError({
                operation: "git.remote.get-url",
                message: `Git remote '${name}' did not return both fetch and push URLs.`,
                details: { name },
              }),
            );
          }
          remotes.push({ name, fetchUrls, pushUrls });
        }
        return remotes;
      });
    },
    listBranches(workingDirectory, remote) {
      if (remote) {
        return Effect.gen(function* () {
          const env = yield* readNoPromptEnvironment(runner, readEnv(), workingDirectory);
          const result = yield* runner(workingDirectory, ["ls-remote", "--heads", "--", remote], {
            env,
            allowFailure: true,
          });
          if (!result.ok)
            return yield* new HostOperationError({
              operation: result.exitCode == null ? "git.execFile" : "git.ls-remote",
              message: combineOutput(result.stdout, result.stderr),
              details: { remote, workingDirectory },
            });
          return nonEmptyLines(result.stdout).map((line) => ({
            name: line.slice(line.indexOf("\t") + "\trefs/heads/".length),
            isRemote: true,
            isCurrent: false,
          }));
        });
      }
      return listBranchesUnchecked(runner, workingDirectory);
    },
    readBranchRefs(repoPath) {
      return readBranchRefs(runner, repoPath);
    },
    listFiles(workingDirectory) {
      return runGit(runner, workingDirectory, [...FILE_LIST_ARGS, "."]).pipe(
        Effect.flatMap(parseMaterializedGitFiles),
      );
    },
    getCurrentBranch(workingDirectory, context) {
      return branch(workingDirectory, context);
    },
    getStatus(workingDirectory, context) {
      return status(workingDirectory, context);
    },
    listChangedFiles(workingDirectory, targetBranch, context) {
      return Effect.gen(function* () {
        if (!context) return yield* loadChangedFiles(runner, workingDirectory, targetBranch);
        const identity = yield* captureIdentity(workingDirectory, context);
        return yield* captureChanges(
          JSON.stringify([identity, targetBranch]),
          context,
          loadChangedFiles(runner, workingDirectory, targetBranch),
        );
      });
    },
    getFilePatch(workingDirectory, input) {
      return readFilePatch(runner, workingDirectory, input);
    },
    getWorktreeStatusData(workingDirectory, targetBranch, diffScope, context) {
      return buildWorktreeStatusData(runner, workingDirectory, targetBranch, diffScope, {
        branch: () => branch(workingDirectory, context),
        status: () => status(workingDirectory, context),
      });
    },
    ...createGitCliLocalChangeMethods(runner, { branch, statusOutput }),
    createWorktree(repoPath, worktreePath, branch, createBranch, startPoint) {
      return worktreeMutations.run(
        repoPath,
        createWorktree(runner, repoPath, worktreePath, branch, createBranch, startPoint),
      );
    },
    configureBranchUpstream(repoPath, worktreePath, branch, upstreamRemote, requireNewTrackingRef) {
      return upstreamConfigWrites.run(
        repoPath,
        configureBranchUpstream(
          runner,
          repoPath,
          worktreePath,
          branch,
          upstreamRemote,
          requireNewTrackingRef,
        ),
      );
    },
    deleteOwnedReference(repoPath, owned) {
      return deleteOwnedReference(runner, repoPath, owned);
    },
    removeWorktree(repoPath, worktreePath, force) {
      return worktreeMutations.run(repoPath, removeWorktree(runner, repoPath, worktreePath, force));
    },
    deleteLocalBranch(repoPath, branch, force, onDeleting) {
      return deleteLocalBranch(runner, repoPath, branch, force, onDeleting);
    },
    restoreDeletedBranch(repoPath, branch) {
      return restoreDeletedBranch(runner, repoPath, branch);
    },
    isBranchIncluded(repoPath, branch, commitOid) {
      return isBranchIncluded(runner, repoPath, branch, commitOid);
    },
    isAncestor(workingDirectory, ancestor, descendant) {
      return isAncestor(runner, workingDirectory, ancestor, descendant);
    },
    suggestedSquashCommitMessage(workingDirectory, sourceBranch, targetBranch) {
      return suggestedSquashCommitMessage(runner, workingDirectory, sourceBranch, targetBranch);
    },
    isMergeIncluded(repoPath, targetOid, appliedTargetOid) {
      return isMergeIncluded(runner, repoPath, targetOid, appliedTargetOid);
    },
    mergeBranch(workingDirectory, request) {
      return mergeBranch(runner, workingDirectory, request);
    },
    switchBranch(workingDirectory, branch, create) {
      return switchBranch(runner, workingDirectory, branch, create);
    },
    fastForward(workingDirectory, reference) {
      return fastForward(runner, workingDirectory, reference).pipe(Effect.asVoid);
    },
    resetKeep(workingDirectory, commitOid) {
      return runGit(runner, workingDirectory, ["reset", "--keep", commitOid]).pipe(Effect.asVoid);
    },
    restoreWorktreeToReference(workingDirectory, reference) {
      return restoreWorktreeToReference(runner, workingDirectory, reference);
    },
    resolveFetchRemotes(workingDirectory, targetBranch) {
      return resolveFetchRemotes(runner, workingDirectory, targetBranch);
    },
    ...createGitRemoteFetchMethods(runner, readEnv),
    ...createGitBranchUpdateMethods(runner, readEnv),
    ...createGitCloneMethods(runner, readEnv),
    ...createGitMergeDetectionMethods(runner),
    pullBranch(workingDirectory) {
      return pullBranch(runner, workingDirectory);
    },
    commitAll(workingDirectory, message) {
      return commitAll(runner, workingDirectory, message);
    },
    readPublicationTarget: (input) => readPublicationTarget(runner, input),
    inspectPublication: (target) => inspectPublication(runner, target),
    pushBranch: (dir, branch, options) => pushBranch(runner, dir, branch, options),
    pushBoundPublication: (dir, input) => pushBoundPublication(runner, dir, input),
    rebaseBranch: (dir, targetBranch) => rebaseBranch(runner, dir, targetBranch),
    rebaseAbort: (dir) => rebaseAbort(runner, dir),
    abortConflict: (dir, operation) => abortConflict(runner, dir, operation),
  };
};

function* regionCommands(regions: string[]): Generator<string[]> {
  const windows = process.platform === "win32";
  // Leave room for the executable and environment. Windows scripts also add UTF-16 quoting and argument names.
  const limit = windows ? 16 * 1024 : 64 * 1024;
  const size = (arg: string) =>
    windows ? Buffer.byteLength(arg, "utf8") * 4 + 64 : Buffer.byteLength(arg, "utf8") + 16;
  const prefixSize = FILE_LIST_ARGS.reduce((total, arg) => total + size(arg), 0);
  let args = [...FILE_LIST_ARGS];
  let bytes = prefixSize;
  for (const path of regions) {
    const arg = `:(literal)${path}`;
    const argSize = size(arg);
    if (args.length > FILE_LIST_ARGS.length && bytes + argSize > limit) {
      yield args;
      args = [...FILE_LIST_ARGS];
      bytes = prefixSize;
    }
    args.push(arg);
    bytes += argSize;
  }
  if (args.length > FILE_LIST_ARGS.length) yield args;
}
