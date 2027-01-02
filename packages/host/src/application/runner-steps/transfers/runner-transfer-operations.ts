import { type TransferInspection, type TransferScope } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { findTaskBranch, relatedTaskBranchTips } from "../../tasks/support/task-branch-tips";
import { toHostOperationError } from "../../../effect/host-errors";
import {
  isFolderPlan,
  planDirectory,
  type GitCleanupPlan,
  type SharedCleanupEntry,
} from "../../../ports/transfer-cleanup";
import {
  createResources,
  invalid,
  ref,
  context,
  external,
  type TransferInput,
  type RunnerTransferDependencies,
} from "./runner-transfer-resources";
import { createFolderTransfer } from "./runner-transfer-folder";
import { createTransferSessions } from "./runner-transfer-sessions";
import { createTransferSettlement } from "./runner-transfer-settlement";

export const createRunnerTransfers = (deps: RunnerTransferDependencies) => {
  const {
    git,
    filesystem,
    digest,
    locations,
    journal,
    actions,
    worktreeFiles,
    checkoutReads,
    store,
  } = deps;
  const resources = createResources(deps);
  const { localDigest, files, checkout, destination, native, reservation, gitReservation, begin } =
    resources;

  const sessions = createTransferSessions(deps, resources);
  const { requireIdle, inspectSessions, captureSessions } = sessions;
  const folder = createFolderTransfer(deps, resources, sessions);

  const readyGit = (s: TransferScope) =>
    Effect.gen(function* () {
      const { r, plan } = yield* gitReservation(s);
      const { preparedFingerprint } = r;
      if (!plan.git) return yield* invalid("No snapshot is ready.");
      if (s.side === "source") {
        yield* git.verify(plan.worktreePath, s.moveId, plan.git);
      } else {
        const fingerprint = yield* git.fingerprint(
          plan.worktreePath,
          s.moveId,
          s.kind === "task" ? plan.git.branch?.name : undefined,
        );
        if (fingerprint !== preparedFingerprint)
          return yield* invalid("The target worktree changed after setup.");
        yield* git.checkContent(plan.repoPath, plan.git);
      }
    });
  return {
    resources,
    captureFolder: folder.capture,
    prepareFolder: folder.prepare,
    inspect: (input: TransferInput<"transfer.inspect">) =>
      Effect.gen(function* () {
        const inspected = yield* folder.inspect(input);
        if (inspected) return inspected;
        const repo = yield* checkout(input);
        const source = input.side === "source";
        const dir =
          source && input.sourceTarget
            ? input.sourceTarget.workingDirectory
            : yield* destination(input);
        if (source && input.sourceTarget)
          yield* checkoutReads.validateSessionTarget(repo, input.sourceTarget);
        if (source) yield* git.requireCheckout(dir, repo);
        else if (!input.prepared) yield* git.requireAbsent(dir);
        const claims = input.kind === "task" ? yield* store.taskBranchClaims.readTask(input) : [];
        const branches = yield* git.branches(repo);
        let claimed: string | undefined;
        if (source && input.kind === "task") {
          const tips = relatedTaskBranchTips(
            branches.map((b) => ({
              ref: "refs/heads/" + b.name,
              oid: b.tip,
              treeOid: b.treeOid,
              worktreePath: b.worktreePath,
            })),
            input.branchPrefix!,
            {
              taskId: input.taskId,
              branchClaims: claims,
              worktreePath: dir,
              targetBranch: input.protectedBranch ?? null,
            },
          );
          const match = findTaskBranch(tips, dir);
          if (match.kind === "ambiguous")
            return yield* invalid("Select one task branch from " + match.branches.join(", "));
          if (match.kind === "found") claimed = match.branch;
        }
        const state = source ? yield* git.inspect(dir, claimed) : null;
        if (input.kind === "task" && state?.branch && state.branch.name !== claimed)
          return yield* invalid("Switch the task worktree off its protected branch.");
        if (source && input.branch && state?.branch)
          yield* git
            .assertAncestor(dir, input.branch.tip, state.branch.tip)
            .pipe(
              Effect.mapError(() =>
                invalid(
                  "Merge or delete the divergent target branch " +
                    input.branch!.name +
                    " before moving.",
                ),
              ),
            );
        if (!source && input.kind === "workspace_session" && input.branchPrefix)
          yield* git.checkBranchName(repo, input.branchPrefix + "/move-" + input.sessionId);
        const candidate = branches.find((b) => b.name === input.plannedBranch);
        if (!source && input.plannedBranch) {
          const competing = (yield* store.taskBranchClaims.list(input)).find(
            (c) =>
              c.branchClaims.includes(input.plannedBranch!) &&
              (input.kind !== "task" || input.taskId !== c.taskId),
          );
          if (competing) return yield* invalid("Branch claimed by " + competing.taskId);
        }
        if (!source && candidate && (candidate.occupied || input.kind !== "task"))
          return yield* invalid(
            `Branch ${candidate.name} is in use. Rename it or switch branches first.`,
          );
        let branch = state?.branch ?? null;
        if (!source && candidate) branch = { name: candidate.name, tip: candidate.tip };
        const inspection: TransferInspection = {
          directory: dir,
          attached: state?.attached ?? false,
          branchNames: branches.map((b) => b.name),
          branch,
          tips: source || input.prepared ? [] : yield* git.tips(repo),
          upstream:
            state?.attached && state.branch ? yield* git.upstream(dir, state.branch.name) : null,
          managed:
            input.kind === "task" ||
            filesystem.parent(dir) === (yield* locations.workspaceSessionFolder(input.workspaceId)),
          terminals: [],
          sessions: [],
          versions: [],
          active: [],
          issues: [],
        };
        yield* inspectSessions(input, dir, inspection);
        return inspection;
      }),
    capture: (s: TransferInput<"transfer.capture">) =>
      Effect.gen(function* () {
        if (s.side !== "source") return yield* invalid("Only a source can capture.");
        const repo = yield* checkout(s),
          dir = s.worktree.sourceDirectory;
        if (s.kind === "task") {
          if (dir !== (yield* destination(s))) return yield* invalid("The task folder changed.");
        } else {
          if (!s.sourceTarget || dir !== s.sourceTarget.workingDirectory)
            return yield* invalid("The chat folder changed.");
          yield* checkoutReads.validateSessionTarget(repo, s.sourceTarget);
        }
        yield* git.requireCheckout(dir, repo);
        for (const session of s.sessions) yield* requireIdle(s.workspaceId, dir, session);
        const r = yield* begin(s, repo, dir);
        r.tips = s.tips;
        const plan = r.plan;
        const state = yield* git.capture(dir, s.moveId, s.worktree.sourceBranch);
        if (
          (state.branch?.name ?? null) !== s.worktree.sourceBranch ||
          state.attached !== Boolean(s.worktree.destinationBranch)
        )
          return yield* invalid("The source branch changed. Review the move again.");
        plan.git = state;
        if (s.worktree.removeSourceWorktree) {
          if (
            dir === repo ||
            (s.kind === "task" && dir !== (yield* destination(s))) ||
            (s.kind === "workspace_session" &&
              filesystem.parent(dir) !== (yield* locations.workspaceSessionFolder(s.workspaceId)))
          )
            return yield* invalid("Keep this unmanaged worktree.");
          plan.pending.push({
            state: "owned",
            item: { kind: "worktree", gitDir: yield* git.gitDir(dir) },
          });
          if (state.branch)
            plan.pending.push({
              state: "owned",
              item: {
                kind: "branch",
                name: state.branch.name,
                expectedTip: state.branch.tip,
                previousTip: null,
                previouslyClaimed: false,
              },
            });
        }
        yield* captureSessions(s, dir, r);
        yield* store.transfers.save(s, plan);
        return state;
      }),
    parts: (request: TransferInput<"transfer.parts">) =>
      Effect.gen(function* () {
        const { plan, items } = yield* reservation(request);
        const pendingBefore = plan.pending.length;
        const storage = files(request);
        for (const key of request.files) {
          const data = yield* storage.read(key);
          if (!data)
            return yield* invalid("A queued attachment is missing. Restore the file and retry.");
          items.push({ kind: "file", key });
          if (key.kind === "queue") {
            const entry: SharedCleanupEntry = {
              state: "owned",
              item: {
                kind: "file",
                key,
                localName: storage.resolve(key),
                digest: digest(data),
              },
            };
            plan.pending.push(entry);
          }
        }
        if (plan.pending.length !== pendingBefore) yield* store.transfers.save(request, plan);
        const start = Number(request.cursor ?? 0);
        const end = start + 50;
        return {
          items: items.slice(start, end),
          next: end < items.length ? String(end) : null,
        };
      }),
    prepare: (s: TransferInput<"transfer.prepare">) => {
      const dir = s.worktree.targetDirectory,
        branch = s.worktree.destinationBranch;
      const actionRun = actions.createRun({
        worktreePath: dir,
        branch: branch ?? "HEAD",
        environment: s.environment,
      });
      const setup = Effect.gen(function* () {
        const { r, plan } = yield* gitReservation(s);
        const state = plan.git;
        if (
          s.side !== "target" ||
          !state ||
          plan.repoPath !== s.repoPath ||
          dir !== plan.worktreePath
        )
          return yield* invalid("The destination changed. Review the move again.");
        yield* git.requireAbsent(dir);
        yield* git.checkContent(plan.repoPath, state);
        r.profiles = s.profiles;
        const name = branch ?? (s.kind === "task" ? state.branch?.name : null);
        if (name) {
          const tip = branch ? state.head : state.branch!.tip;
          const prior = (yield* git.branches(plan.repoPath)).find((b) => b.name === name);
          const claims = (yield* store.taskBranchClaims.list(s)).find((c) =>
            c.branchClaims.includes(name),
          );
          if (
            prior?.occupied ||
            (prior && s.kind !== "task") ||
            (claims && (s.kind !== "task" || claims.taskId !== s.taskId))
          )
            return yield* invalid(`Branch ${name} is already in use.`);
          if (prior) yield* git.assertAncestor(plan.repoPath, prior.tip, tip);
          const pending: GitCleanupPlan["pending"][number] = {
            state: "intent",
            item: {
              kind: "branch",
              name,
              expectedTip: tip,
              previousTip: prior?.tip ?? null,
              previouslyClaimed: !!claims,
            },
          };
          plan.pending.push(pending);
          yield* store.transfers.save(s, plan);
          yield* git.branch(plan.repoPath, name, tip, prior?.tip ?? null);
          pending.state = "owned";
          yield* store.transfers.save(s, plan);
          if (s.kind === "task")
            yield* store.taskBranchClaims.claim({
              workspaceId: s.workspaceId,
              claims: [{ taskId: s.taskId, branchName: name }],
            });
        }
        const pending: GitCleanupPlan["pending"][number] = {
          state: "intent",
          item: { kind: "worktree", gitDir: null },
        };
        plan.pending.unshift(pending);
        yield* store.transfers.save(s, plan);
        pending.item = {
          kind: "worktree",
          gitDir: yield* git.create(plan.repoPath, dir, state.head, branch),
        };
        pending.state = "owned";
        yield* store.transfers.save(s, plan);
        yield* worktreeFiles.copyConfiguredPaths(plan.repoPath, dir, s.copyPaths);
        yield* actionRun.run({ context: context(s), actions: s.actions }).pipe(
          Effect.onExit(() => {
            plan.terminalIds = actionRun.terminalIds();
            return store.transfers.save(s, plan).pipe(Effect.orDie);
          }),
        );
        yield* git.restore(dir, state);
        r.preparedFingerprint = yield* git.fingerprint(
          dir,
          s.moveId,
          s.kind === "task" ? state.branch?.name : undefined,
        );
        return { workingDirectory: dir, branchName: branch, terminalIds: plan.terminalIds };
      });
      return Effect.result(
        setup.pipe(Effect.mapError((e) => toHostOperationError(e, "transfer.prepare"))),
      ).pipe(Effect.map((prepared) => ({ prepared, actionResults: actionRun.results })));
    },
    ready: (s: TransferInput<"transfer.ready">) =>
      Effect.gen(function* () {
        const { plan } = yield* reservation(s);
        const directory = planDirectory(plan);
        for (const { item } of plan.pending) {
          if (item.kind === "file" && s.side === "target") {
            const data = yield* files(s).read(item.key);
            if (!data || digest(data) !== item.digest)
              return yield* invalid("The target file changed. Check " + item.localName);
          }
          if (item.kind === "session") {
            yield* requireIdle(s.workspaceId, directory, item.session);
            const port = yield* native(s, item.session);
            const { content } = yield* external(() =>
              port.exportSession(ref(directory, item.session)),
            );
            if (localDigest(content) !== item.digest)
              return yield* invalid(`Session ${item.session.id} changed during transfer.`);
          }
        }
        yield* isFolderPlan(plan) ? folder.ready(s) : readyGit(s);
        return { cursor: yield* journal.lastCursor() };
      }),
    settle: createTransferSettlement(deps, resources),
  };
};
