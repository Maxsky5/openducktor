import { HostValidationError } from "../../../effect/host-errors";
import { Effect } from "effect";

import { hasSessionWork } from "../../agent-sessions/session-foreground-readiness";
import type { TransferScope } from "@openducktor/contracts/runner-link";
import {
  isFolderPlan,
  type FolderCleanupPlan,
  type SharedCleanupEntry,
} from "../../../ports/transfer-cleanup";
import {
  invalid,
  external,
  ref,
  type TransferInput,
  type RunnerTransferDependencies,
  type TransferResources,
} from "./runner-transfer-resources";

export function createTransferSettlement(
  {
    git,
    actions,
    store,
    live,
    terminals,
    hooks,
    readSessionRootRefs,
    sessionFolders,
  }: RunnerTransferDependencies,
  resources: TransferResources,
) {
  const { localDigest, files, native } = resources;
  /** Checks that an item without a confirmed write left nothing to remove. */
  const confirmAbsent = (s: TransferScope, dir: string, item: SharedCleanupEntry["item"]) =>
    Effect.gen(function* () {
      if (item.kind === "session") {
        const port = yield* native(s, item.session);
        const directory = yield* external(() => port.sessionDirectory(ref(dir, item.session)));
        if (directory === dir)
          return yield* invalid(
            `Verify the unconfirmed session ${item.session.id} before removing its worktree.`,
          );
        return;
      }
      const target = files(s);
      const key = item.key;
      if (target.resolve(key) !== item.localName)
        return yield* invalid("Restore the original file store before retrying cleanup.");
      if ((yield* target.read(key)) !== null)
        return yield* invalid(
          `Check the unconfirmed ${key.kind} file ${"id" in key ? key.id : key.basename}. Move it aside and retry cleanup.`,
        );
    });
  /** The IDs of the sessions that the workspace still owns. One settle reads them at most once. */
  const readOwners = ({ workspaceId }: TransferScope) =>
    Effect.cached(
      readSessionRootRefs({ runnerId: terminals.runnerId, workspaceId }).pipe(
        Effect.map((roots) => new Set(roots.map((root) => root.externalSessionId))),
      ),
    );
  type Owners = Effect.Success<ReturnType<typeof readOwners>>;
  /** Removes a session or a file that the move owns. */
  const removeItem = (
    s: TransferScope,
    dir: string,
    item: SharedCleanupEntry["item"],
    owners: Owners,
  ) =>
    Effect.gen(function* () {
      if (item.kind === "file")
        return yield* files(s).remove(item.key, item.localName, item.digest!);
      if ((yield* owners).has(item.session.id))
        return yield* invalid(
          "Another owner uses session " +
            item.session.id +
            ". Check its ownership before retrying cleanup.",
        );
      const port = yield* native(s, item.session);
      const target = ref(dir, item.session);
      const tree = yield* external(() => port.tree(target));
      if (
        tree.length !== 1 ||
        localDigest((yield* external(() => port.exportSession(target))).content) !== item.digest
      )
        return yield* invalid(`Keep changed session ${item.session.id}.`);
      const sessionRef = {
        workspaceId: s.workspaceId,
        runnerId: terminals.runnerId,
        runtimeKind: item.session.kind,
        runtimeProfileId: item.session.profileId,
        ...target,
      };
      const observed = yield* live.live.read(sessionRef);
      if (observed.type === "live") {
        if (hasSessionWork(observed.session))
          return yield* invalid("Stop active session " + item.session.id + " before cleanup.");
        yield* live.live.releaseSession(sessionRef);
      }
      yield* external(() => port.removeSession(target));
    });
  /** The error becomes the saved status of the move, so it has no output of the system. */
  const removeFolder = (workingDirectory: string) =>
    sessionFolders
      .remove({ workingDirectory })
      .pipe(
        Effect.catchTag("HostOperationError", () =>
          invalid(
            `Could not delete the session folder ${workingDirectory}. Close the programs that use it and check that you can delete it, then retry the cleanup.`,
          ),
        ),
      );
  /** Settles an owned folder, or returns the question that the server must answer first. */
  const settleOwnedFolder = (s: TransferInput<"transfer.settle">, directory: string) =>
    Effect.gen(function* () {
      if (s.side === "source") {
        if (!s.folder)
          return {
            remaining: [],
            requiresRemoval: { directory, branch: null, worktree: false, folder: true as const },
          };
        if (s.folder.directory !== directory)
          return yield* invalid("The session folder changed. Retry the cleanup.");
        if (s.folder.action === "keep") return null;
      }
      yield* removeFolder(directory);
      return null;
    });
  /** Removes what a folder move no longer needs. The source asks the server about its folder. */
  const settleFolder = (
    s: TransferInput<"transfer.settle">,
    plan: FolderCleanupPlan,
    owners: Owners,
  ) =>
    Effect.gen(function* () {
      const dir = plan.folderPath;
      for (let entry = plan.pending[0]; entry; entry = plan.pending[0]) {
        const { item, state } = entry;
        if (item.kind !== "folder")
          yield* state === "intent"
            ? confirmAbsent(s, dir, item)
            : removeItem(s, dir, item, owners);
        else if (state === "owned") {
          const question = yield* settleOwnedFolder(s, dir);
          if (question) return question;
        } else if (!(yield* sessionFolders.discardEmpty({ workingDirectory: dir })).removed)
          return yield* invalid(
            `Check the unconfirmed folder ${dir}. Move its files away and retry cleanup.`,
          );
        plan.pending.shift();
        yield* store.transfers.save(s, plan);
      }
      return null;
    });
  return (s: TransferInput<"transfer.settle">) =>
    Effect.gen(function* () {
      const importing = resources.reservations.get(s.moveId)?.importing;
      if (importing) yield* Effect.promise(() => importing);
      const plan = yield* store.transfers.read(s);
      if (!plan) return { remaining: [] };
      const removeItems = (s.side === "source") === (s.decision === "committed");
      const owners = yield* readOwners(s);
      return yield* Effect.gen(function* () {
        if (isFolderPlan(plan)) {
          const pending = removeItems ? yield* settleFolder(s, plan, owners) : null;
          if (pending) return pending;
          yield* store.transfers.clear(s);
          resources.reservations.delete(s.moveId);
          return { remaining: [] };
        }
        const dir = plan.worktreePath;
        if ((yield* resources.checkout(s)) !== plan.repoPath)
          return yield* invalid("Restore the original checkout before trying cleanup.");
        if (removeItems) {
          if (plan.terminalIds.length)
            yield* actions.stopTerminals(
              { worktreePath: dir, branch: plan.git?.branch?.name ?? "HEAD" },
              plan.terminalIds,
            );
          while (plan.pending.length) {
            const entry = plan.pending[0]!;
            const item = entry.item;
            if (entry.state === "intent") {
              if (s.side !== "target")
                return yield* invalid("Verify the source cleanup plan before retrying.");
              switch (item.kind) {
                case "session":
                case "file":
                  yield* confirmAbsent(s, dir, item);
                  break;
                case "branch": {
                  const current = (yield* git.branches(plan.repoPath)).find(
                    (b) => b.name === item.name,
                  );
                  if ((current?.tip ?? null) !== item.previousTip) {
                    const action = item.previousTip
                      ? `restore it to ${item.previousTip}`
                      : "move it aside";
                    return yield* invalid(
                      `Check branch ${item.name}. Back up your work, ${action} and retry cleanup.`,
                    );
                  }
                  break;
                }
                case "worktree":
                  if (!(yield* git.worktreeAbsent(plan.repoPath, dir)))
                    return yield* invalid(
                      "Check the target folder and git worktree list. Back up your work and move the unconfirmed worktree aside before retrying cleanup.",
                    );
                  break;
              }
              plan.pending.shift();
              yield* store.transfers.save(s, plan);
              continue;
            }
            if (item.kind === "worktree" || item.kind === "branch") {
              const planned = plan.pending
                .map((p) => p.item)
                .find((candidate) => candidate.kind === "branch");
              const branch = planned?.name ?? null;
              if (item.kind === "worktree" && s.side === "target" && s.removal) {
                const actual = yield* git.inspect(dir);
                if (
                  !plan.git ||
                  actual.head !== plan.git.head ||
                  actual.attached !== plan.git.attached ||
                  (actual.attached && actual.branch?.name !== branch)
                )
                  return yield* invalid(
                    "The target worktree changed. Check its branch and HEAD before retrying cleanup.",
                  );
              }
              if (!s.removal)
                return {
                  remaining: [],
                  requiresRemoval: { directory: dir, branch, worktree: item.kind === "worktree" },
                };
              if (
                s.removal.directory !== dir ||
                s.removal.repoPath !== plan.repoPath ||
                (branch && s.removal.protectedBranch === branch)
              )
                return yield* invalid(
                  "Review the worktree and its protected branch before removal.",
                );
              if (s.removal.stage === "hooks" && (item.kind !== "worktree" || s.side !== "source"))
                return yield* invalid("The cleanup plan changed. Review it before retrying.");
            }
            switch (item.kind) {
              case "worktree": {
                if (s.side === "source") {
                  if (!plan.git || !s.removal)
                    return yield* invalid("Check the original worktree before removal.");
                  const verify = git
                    .verify(dir, s.moveId, plan.git)
                    .pipe(
                      Effect.mapError(() =>
                        invalid(
                          "The source worktree no longer matches the captured state or cannot be verified.",
                        ),
                      ),
                    );
                  yield* verify;
                  if (s.removal.stage === "hooks") {
                    yield* hooks
                      .runBeforeRemovalHooks({
                        worktreePath: dir,
                        commands: s.removal.beforeWorktreeRemoval,
                        environment: s.removal.environment,
                      })
                      .pipe(
                        Effect.mapError(() => invalid("The beforeWorktreeRemoval hook failed.")),
                      );
                    return { remaining: [] };
                  }
                }
                yield* git.requireCheckout(dir, plan.repoPath);
                yield* git.remove(plan.repoPath, dir, item.gitDir!);
                break;
              }
              case "branch": {
                const claim = (yield* store.taskBranchClaims.list(s)).find((c) =>
                  c.branchClaims.includes(item.name),
                );
                if (claim && (s.kind !== "task" || s.taskId !== claim.taskId))
                  return yield* invalid("Keep the branch of task " + claim.taskId);
                const existing = (yield* git.branches(plan.repoPath)).find(
                  (b) => b.name === item.name,
                );
                if (existing?.occupied || existing?.tip !== item.expectedTip)
                  return yield* invalid(`Keep changed branch ${item.name}.`);
                if (item.previousTip)
                  yield* git.restoreBranch(
                    plan.repoPath,
                    item.name,
                    item.previousTip,
                    item.expectedTip,
                  );
                else yield* git.branch(plan.repoPath, item.name, null, item.expectedTip);
                if (s.kind === "task" && !item.previouslyClaimed)
                  yield* store.taskBranchClaims.release({
                    workspaceId: s.workspaceId,
                    branchNames: [item.name],
                  });
                break;
              }
              case "file":
              case "session":
                yield* removeItem(s, dir, item, owners);
                break;
            }
            plan.pending.shift();
            yield* store.transfers.save(s, plan);
          }
        }
        yield* git.clear(plan.repoPath, s.moveId);
        yield* store.transfers.clear(s);
        resources.reservations.delete(s.moveId);
        return { remaining: [] };
      }).pipe(
        Effect.catch((error) => {
          // Keep command output, environment and native payloads out of durable status.
          const remaining = new Set<string>();
          if (removeItems) {
            for (const { item } of plan.pending)
              remaining.add(item.kind === "file" ? item.key.kind : item.kind);
          }
          if (!isFolderPlan(plan)) remaining.add("temporary Git data");
          if (remaining.size === 0) remaining.add("cleanup plan");
          const message =
            error instanceof HostValidationError
              ? error.message.slice(0, 512)
              : "Could not finish cleanup of " + [...remaining][0] + ".";
          return Effect.succeed({ remaining: [...remaining], failure: { message } });
        }),
      );
    });
}
