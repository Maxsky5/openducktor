import { createHash } from "node:crypto";
import path from "node:path";
import {
  transferFileSchema,
  type TRANSFER_OPERATIONS,
  type TransferInspection,
  type TransferNative,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { transferGit as git } from "../../../adapters/git/transfer-git";
import { hasSessionWork } from "../../../application/agent-sessions/session-foreground-readiness";
import {
  findTaskBranch,
  relatedTaskBranchTips,
} from "../../../application/tasks/support/task-branch-tips";
import { toHostOperationError } from "../../../effect/host-errors";
import { runPreparation } from "../../../interface/runner-link/runner/worktree-start-operation-handlers";
import type { OperationHandlers } from "../../../interface/runner-link/runner-link-operations";
import type { CleanupPlan } from "../../../ports/transfer-cleanup";
import {
  createResources,
  invalid,
  ref,
  localDigest,
  context,
  external,
  type Deps,
} from "./runner-transfer-resources";
import { createTransferSettlement } from "./runner-transfer-settlement";
import { createTransferStream } from "./runner-transfer-stream";

const sessionKey = (profileId: string, id: string): string => JSON.stringify([profileId, id]);

export const createRunnerTransfers = (deps: Deps) => {
  const { locations, terminals, live, journal, actions, worktreeFiles, checkoutReads, store } =
    deps;
  const resources = createResources(deps);
  const { files, checkout, destination, native, reservation, begin } = resources;
  const stream = createTransferStream(resources);
  const activity = (workspaceId: string, dir: string, member: TransferNative) =>
    Effect.gen(function* () {
      const identity = {
        ...ref(dir, member),
        runnerId: terminals.runnerId,
        workspaceId,
        runtimeKind: member.kind,
        runtimeProfileId: member.profileId,
      };
      const result = yield* live.live.read(identity);
      const snapshot = result.type === "live" ? result.session : null;
      if (snapshot?.statusUnavailableReason)
        return yield* invalid(member.id + ": " + snapshot.statusUnavailableReason);
      const scheduled = live.autoResume.hasScheduled(identity);
      if (!scheduled && (!snapshot || !hasSessionWork(snapshot))) return null;
      return {
        session: identity,
        itemId: sessionKey(member.profileId, member.id),
        label:
          (snapshot?.title || member.id) +
          " · " +
          (scheduled ? "scheduled resume" : snapshot?.activity),
      };
    });
  const requireIdle = (workspaceId: string, dir: string, member: TransferNative) =>
    Effect.gen(function* () {
      if (yield* activity(workspaceId, dir, member))
        return yield* invalid("Wait for session " + member.id + " to become idle.");
    });
  const operations: OperationHandlers<typeof TRANSFER_OPERATIONS> = {
    "transfer.inspect": (input) =>
      Effect.gen(function* () {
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
            path.dirname(dir) === (yield* locations.workspaceSessionFolder(input.workspaceId)),
          terminals: [],
          sessions: [],
          versions: [],
          active: [],
          issues: [],
        };
        if (source)
          inspection.terminals = (yield* terminals.list(input)).terminals.map((t) => ({
            id: t.terminalId,
            title: t.label,
          }));
        if (source && input.kind === "workspace_session")
          for (const sessionId of input.childIds ?? []) {
            const list = yield* terminals.list({
              workspaceId: input.workspaceId,
              kind: input.kind,
              sessionId,
            });
            inspection.terminals.push(
              ...list.terminals.map((t) => ({ id: t.terminalId, title: t.label })),
            );
          }
        for (const profileId of input.profileIds) {
          const status = yield* live.runtimeRegistry.status(profileId);
          if (!status?.version || status.state !== "ready")
            return yield* invalid(`Start or update runtime profile ${profileId} before moving.`);
          inspection.versions.push({ profileId, version: status.version });
        }
        const remaining = new Map<string, TransferInspection["sessions"][number]>();
        for (const s of input.sessions) {
          if (remaining.has(sessionKey(s.profileId, s.id))) continue;
          const port = yield* native(input, s);
          const tree = yield* external(() => port.tree(ref(dir, s)));
          for (const m of tree) {
            const key = sessionKey(s.profileId, m.externalSessionId);
            if (!remaining.has(key))
              remaining.set(key, {
                ...s,
                id: m.externalSessionId,
                parentId: m.parentId,
                model: m.model,
              });
          }
        }
        while (remaining.size) {
          const count = remaining.size;
          for (const [key, session] of remaining) {
            if (session.parentId && remaining.has(sessionKey(session.profileId, session.parentId)))
              continue;
            inspection.sessions.push(session);
            remaining.delete(key);
          }
          if (remaining.size === count)
            return yield* invalid("The session family contains a circular link.");
        }
        if (source)
          for (const member of inspection.sessions) {
            const work = yield* activity(input.workspaceId, dir, member);
            if (work) inspection.active.push(work);
          }
        return inspection;
      }),
    "transfer.capture": (s) =>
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
              path.dirname(dir) !== (yield* locations.workspaceSessionFolder(s.workspaceId)))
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
        for (const session of s.sessions) {
          const port = yield* native(s, session);
          const { content } = yield* external(() => port.exportSession(ref(dir, session)));
          plan.pending.unshift({
            state: "owned",
            item: { kind: "session", session, digest: localDigest(content) },
          });
          r.items.push({ kind: "native", session, digest: content.digest });
          for (const asset of content.assets) {
            const key = transferFileSchema.safeParse(asset);
            if (key.success && (yield* external(() => files(s).read(key.data))))
              r.items.push({ kind: "file", key: key.data });
          }
        }
        yield* store.transfers.save(s, plan);
        return state;
      }),
    "transfer.parts": (request) =>
      Effect.gen(function* () {
        const { plan, items } = yield* reservation(request);
        const pendingBefore = plan.pending.length;
        const storage = files(request);
        for (const key of request.files) {
          const data = yield* external(() => storage.read(key));
          if (!data)
            return yield* invalid("A queued attachment is missing. Restore the file and retry.");
          items.push({ kind: "file", key });
          if (key.kind === "queue")
            plan.pending.push({
              state: "owned",
              item: {
                kind: "file",
                key,
                localName: storage.resolve(key),
                digest: createHash("sha256").update(data).digest("hex"),
              },
            });
        }
        if (plan.pending.length !== pendingBefore) yield* store.transfers.save(request, plan);
        const start = Number(request.cursor ?? 0);
        const end = start + 50;
        return {
          items: items.slice(start, end),
          next: end < items.length ? String(end) : null,
        };
      }),
    "transfer.prepare": (s, _signal, emit) => {
      const dir = s.worktree.targetDirectory,
        branch = s.worktree.destinationBranch;
      const actionRun = actions.createRun({
        worktreePath: dir,
        branch: branch ?? "HEAD",
        environment: s.environment,
      });
      const setup = Effect.gen(function* () {
        const r = yield* reservation(s);
        const { plan } = r;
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
          const pending: CleanupPlan["pending"][number] = {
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
        const pending: CleanupPlan["pending"][number] = {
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
      return runPreparation(
        emit,
        Effect.result(
          setup.pipe(Effect.mapError((e) => toHostOperationError(e, "transfer.prepare"))),
        ).pipe(Effect.map((prepared) => ({ prepared, actionResults: actionRun.results }))),
      );
    },
    "transfer.ready": (s) =>
      Effect.gen(function* () {
        const { plan, preparedFingerprint } = yield* reservation(s);
        if (!plan.git) return yield* invalid("No snapshot is ready.");
        for (const { item } of plan.pending) {
          if (item.kind === "file" && s.side === "target") {
            const data = yield* external(() => files(s).read(item.key));
            if (!data || createHash("sha256").update(data).digest("hex") !== item.digest)
              return yield* invalid("The target file changed. Check " + item.localName);
          }
          if (item.kind === "session") {
            yield* requireIdle(s.workspaceId, plan.worktreePath, item.session);
            const port = yield* native(s, item.session);
            const { content } = yield* external(() =>
              port.exportSession(ref(plan.worktreePath, item.session)),
            );
            if (localDigest(content) !== item.digest)
              return yield* invalid(`Session ${item.session.id} changed during transfer.`);
          }
        }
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
        return { cursor: yield* journal.lastCursor() };
      }),
    "transfer.settle": createTransferSettlement(deps, resources),
  };

  return { operations, stream };
};
