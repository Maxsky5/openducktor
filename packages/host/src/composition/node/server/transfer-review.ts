import { createHash } from "node:crypto";
import {
  RUNNER_TRANSFER_CAPABILITY,
  effectiveWorkspaceSessionTargetBranch,
  UPSTREAM_TARGET_BRANCH,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeDescriptor,
  type RuntimeKind,
  type TransferWorktree,
  type TransferOwner,
  transferOwnerKey,
  type TransferReview,
  type TransferReviewInput,
  type TransferModel,
  type TransferProblem,
  type AgentRuntimeCatalog,
} from "@openducktor/contracts";
import {
  RUNNER_STREAMS,
  RUNNER_DURABLE_JOURNAL,
  type TransferNative,
} from "@openducktor/contracts/runner-link";
import { describeWorktreeOwners, compareRuntimeVersion, findCatalogModel } from "@openducktor/core";
import { Effect } from "effect";
import { requireShared } from "../../../application/workspaces/shared-repo-settings-reads";
import { readWorktreePathOwners } from "../../../application/workspaces/workspace-session-worktree-owners";
import { cleanTaskBranchPrefix } from "../../../domain/task/task-branch-policy";
import { requireCheckout } from "../../../domain/workspace-checkout";
import { HostValidationError, toHostOperationError } from "../../../effect/host-errors";
import { withRunner, type RunnerConnection } from "../../../ports/runner-registry-port";
import { transferModelProblem } from "../../../application/agent-sessions/transferred-launch";
import type { NodeServerServices } from "./node-server-handlers";

export const invalid = (message: string) => new HostValidationError({ message });
export const problem = (
  subject: string,
  cause: string,
  action = "Correct the problem and review the move again.",
): TransferProblem => ({ subject, cause, action });
export const nativeOf = ({ id, kind, profileId, parentId }: TransferNative) => ({
  id,
  kind,
  profileId,
  parentId,
});

const runtimes: Record<RuntimeKind, RuntimeDescriptor> = RUNTIME_DESCRIPTORS_BY_KIND;

function worktreeSource(
  owner: TransferOwner,
  checkout: boolean,
  shared: boolean,
): TransferWorktree["source"] {
  if (owner.kind === "task") return "task";
  if (checkout) return "checkout";
  return shared ? "shared" : "worktree";
}

export const settings = (
  services: NodeServerServices,
  connection: RunnerConnection,
  workspaceId: string,
) =>
  withRunner(
    connection,
    Effect.gen(function* () {
      const config = yield* requireShared(
        yield* services.workspaceSettingsService.readRepoSettings(workspaceId),
        [
          "branchPrefix",
          "actions",
          "worktreeCopyPaths",
          "environment",
          "beforeWorktreeRemoval",
          "defaultTargetBranch",
        ] as const,
      );
      const checkout = yield* requireCheckout(config, connection.authority.runnerId);
      return { ...config, repoPath: checkout.repoPath };
    }),
  );
export const otherWorktreeOwners = (
  services: NodeServerServices,
  connection: RunnerConnection,
  owner: TransferOwner,
  directory: string,
  excludeFamily: boolean,
) => {
  const taskIds = excludeFamily && owner.kind === "task" ? [owner.taskId] : [];
  return withRunner(
    connection,
    readWorktreePathOwners(services.taskSessions.ownerReads, owner, [directory], {
      source:
        excludeFamily && owner.kind === "workspace_session"
          ? { kind: "chat", sessionId: owner.sessionId }
          : { kind: "tasks", taskIds },
      history: "required",
    }),
  ).pipe(Effect.map(({ owners }) => describeWorktreeOwners(owners).length > 0));
};

export const reviewTransfer = (
  services: NodeServerServices,
  input: TransferReviewInput,
  prepared?: string,
) =>
  Effect.gen(function* () {
    const registry = services.ports.runners.registry;
    const store = services.assets.transfers;
    const family = yield* store.family(input);
    const { owner, runnerId: sourceRunnerId, title } = family;
    const { workspaceId } = owner;
    const { runners } = yield* registry.list();
    const bindings = yield* registry.listBindings({ workspaceId });
    const pending = yield* store.list(workspaceId);
    const ownerKey = transferOwnerKey(owner);
    const blockersFor = (runnerId: string) => {
      const row = runners.find((r) => r.runnerId === runnerId);
      const label = row?.displayName ?? runnerId;
      if (row?.status !== "online")
        return [
          {
            runnerId,
            subject: label,
            cause: row?.status === "recovering" ? "Reconnecting." : "Offline.",
            action:
              row?.status === "recovering"
                ? "Wait for the connection to finish."
                : "Reconnect the runner to continue.",
          },
        ];
      if (
        ![RUNNER_TRANSFER_CAPABILITY, RUNNER_STREAMS, RUNNER_DURABLE_JOURNAL].every((c) =>
          row.capabilities.includes(c),
        )
      )
        return [
          problem(label, "Runner cannot move sessions.", "Update OpenDucktor on this runner."),
        ];
      if (!bindings.some((b) => b.runnerId === runnerId))
        return [problem(label, "No workspace checkout.", "Link the workspace on this runner.")];
      if (
        pending.some(
          (m) =>
            m.decision &&
            transferOwnerKey(m) === ownerKey &&
            m.cleanup.some((c) => c.runnerId === runnerId),
        )
      )
        return [problem(label, "Earlier cleanup is incomplete.", "Retry cleanup first.")];
      return [];
    };
    const review: TransferReview = {
      title,
      owner,
      sourceRunnerId,
      worktree: null,
      members: family.members.map((m) => ({ id: m.memberId, title: m.title })),
      models: [],
      terminals: [],
      targets: runners
        .filter((r) => r.runnerId !== sourceRunnerId && r.status !== "revoked")
        .map((r) => ({ runnerId: r.runnerId, blockers: blockersFor(r.runnerId) })),
      choices: [],
      blockers: blockersFor(sourceRunnerId),
      warnings: [],
      reviewKey: null,
    };
    for (const m of family.members)
      if (!m.draft && !runtimes[m.kind].capabilities.sessionLifecycle.sessionTransfer)
        review.blockers.push(
          problem(
            m.title,
            `${m.kind} cannot transfer complete native sessions.`,
            "Keep this conversation on the source runner.",
          ),
        );
    const targetId = input.targetRunnerId;
    if (targetId === sourceRunnerId) return yield* invalid("Choose a different runner.");
    if (targetId) review.blockers.push(...blockersFor(targetId));
    if (!targetId || review.blockers.length) return { review, family, ready: null };
    const source = yield* registry.resolve(
      { runnerId: sourceRunnerId, workspaceId },
      RUNNER_TRANSFER_CAPABILITY,
    );
    const target = yield* registry.resolve(
      { runnerId: targetId, workspaceId },
      RUNNER_TRANSFER_CAPABILITY,
    );
    const targetConfig = yield* settings(services, target, workspaceId);
    const sourceConfig = yield* settings(services, source, workspaceId);
    const targetProfiles = family.members.length
      ? yield* target.link.runner.invoke("runtimeProfiles.listActive", {})
      : [];
    const sourceProfiles = family.members.length
      ? yield* source.link.runner.invoke("runtimeProfiles.listActive", {})
      : [];
    const mappings = new Map(input.profiles?.map((p) => [p.sourceProfileId, p]));
    const replacements = new Map(input.replacements?.map((c) => [c.memberId, c.model]));
    if (
      mappings.size !== (input.profiles?.length ?? 0) ||
      replacements.size !== (input.replacements?.length ?? 0)
    )
      return yield* invalid("Remove duplicate profile and model choices.");
    const protectedBranch = family.comparison?.branch ?? sourceConfig.defaultTargetBranch.branch;
    const members = family.members.map((m) => ({ ...m }));
    const sessions = members.filter((m) => !m.draft).map(nativeOf);
    const inspection = yield* source.link.runner.invoke("transfer.inspect", {
      ...owner,
      side: "source",
      sessions,
      profileIds: [...new Set(sessions.map((m) => m.profileId))],
      branch: null,
      childIds: family.ids.slice(1),
      branchPrefix: sourceConfig.branchPrefix,
      protectedBranch,
      ...(family.sourceTarget && { sourceTarget: family.sourceTarget }),
    });
    review.terminals = inspection.terminals;
    for (const session of inspection.sessions) {
      if (
        session.parentId &&
        !inspection.sessions.some(
          (p) => p.id === session.parentId && p.profileId === session.profileId,
        )
      )
        review.blockers.push(
          problem(
            session.id,
            "Needs parent " + session.parentId,
            "Keep both sessions on the same runner.",
          ),
        );
      const m = members.find((m) => m.id === session.id && m.profileId === session.profileId);
      if (m) {
        m.parentId = session.parentId;
        if (!m.model) m.model = session.model;
        continue;
      }
      const memberId = JSON.stringify([session.kind, session.profileId, session.id]);
      members.push({ ...session, memberId, title: session.id });
      review.members.push({ id: memberId, title: session.id });
    }
    if (inspection.sessions.length) {
      const ids = inspection.sessions.map((s) => s.id);
      for (const row of yield* store.sessionOwners(sourceRunnerId, ids)) {
        if (
          row.workspaceId !== workspaceId ||
          (row.kind === "task"
            ? owner.kind !== "task" || row.taskId !== owner.taskId
            : !family.ids.includes(row.sessionId))
        )
          review.blockers.push(
            problem(
              row.externalSessionId,
              "This native session belongs to another task or chat.",
              "Keep this family on the source runner.",
            ),
          );
      }
      for (const row of yield* store.sessionOwners(targetId, ids))
        review.blockers.push(
          problem(
            row.externalSessionId,
            "The target already owns this session.",
            "Choose a different runner.",
          ),
        );
    }
    const shared = yield* otherWorktreeOwners(services, source, owner, inspection.directory, true);
    if (owner.kind === "task" && shared)
      review.blockers.push(
        problem(title, "Other work uses the task folder.", "Close that work before moving."),
      );
    const checkout = family.sourceTarget?.kind === "local_repo_root";
    const branch = inspection.branch?.name ?? null;
    const removeSourceWorktree =
      !checkout &&
      !shared &&
      inspection.managed &&
      (owner.kind === "task" || family.origin === "created_for_session") &&
      (!branch || branch !== sourceConfig.defaultTargetBranch.branch);
    let destinationBranch = inspection.attached ? branch : null;
    const needsNewBranch =
      !!destinationBranch && !removeSourceWorktree && owner.kind === "workspace_session";
    const destination = yield* target.link.runner.invoke("transfer.inspect", {
      ...owner,
      side: "target",
      sessions: [],
      profileIds: [],
      branch: inspection.branch,
      prepared: !!prepared,
      ...(needsNewBranch && { branchPrefix: cleanTaskBranchPrefix(targetConfig.branchPrefix) }),
      plannedBranch: prepared || needsNewBranch ? null : branch,
    });
    if (
      destination.branch &&
      inspection.branch &&
      destination.branch.tip !== inspection.branch.tip
    ) {
      yield* source.link.runner.invoke("transfer.inspect", {
        ...owner,
        side: "source",
        branch: destination.branch,
        branchPrefix: sourceConfig.branchPrefix,
        protectedBranch,
        profileIds: [],
        sessions: [],
      });
    }
    if (needsNewBranch) {
      const occupied = new Set([...inspection.branchNames, ...destination.branchNames]);
      const base = cleanTaskBranchPrefix(targetConfig.branchPrefix) + "/move-" + owner.sessionId;
      destinationBranch = base;
      for (let i = 2; occupied.has(destinationBranch); i++) destinationBranch = base + "-" + i;
    }
    if (prepared) destination.directory = prepared;
    const comparison = checkout
      ? effectiveWorkspaceSessionTargetBranch(
          "local_repo_root",
          family.comparison,
          sourceConfig.defaultTargetBranch,
        )
      : family.comparison;
    review.worktree = {
      source: worktreeSource(owner, checkout, shared),
      sourceDirectory: inspection.directory,
      sourceBranch: branch,
      removeSourceWorktree,
      targetDirectory: destination.directory,
      destinationBranch,
      comparison: comparison?.branch === UPSTREAM_TARGET_BRANCH ? inspection.upstream : comparison,
    };
    if (!removeSourceWorktree)
      review.warnings.push(
        problem(
          "This move includes changes from other work",
          "All changes that Git does not ignore will be copied.",
          "The source folder and branch stay in place.",
        ),
      );
    const catalogs = new Map<string, AgentRuntimeCatalog["models"]>();
    const versions = new Map<string, string | null>();
    for (const member of members) {
      const { kind, profileId } = member;
      const usable = targetProfiles
        .filter((p) => p.enabled && p.runtimeKind === kind)
        .map(({ id, name }) => ({ id, name }));
      const mapping = mappings.get(profileId);
      if (
        mapping &&
        (mapping.kind !== kind || !usable.some((p) => p.id === mapping.targetProfileId))
      )
        return yield* invalid("Choose an enabled profile of " + kind);
      const selectedId = mapping?.targetProfileId ?? usable.find((p) => p.id === kind)?.id ?? null;
      if (!review.choices.some((c) => c.sourceProfileId === profileId))
        review.choices.push({
          kind,
          sourceProfileId: profileId,
          sourceName: sourceProfiles.find((p) => p.id === profileId)?.name ?? profileId,
          usable,
          selectedId,
        });
      if (!selectedId) {
        review.blockers.push(
          problem(
            member.title,
            "No target profile selected for " + kind,
            "Enable and select a matching runtime profile.",
          ),
        );
        continue;
      }
      if (!member.draft) {
        const minimum =
          runtimes[kind].capabilities.sessionLifecycle.sessionTransfer?.minimumRuntimeVersion;
        if (!versions.has(selectedId)) {
          const status = yield* target.link.runner.invoke("runtime.status", {
            runtimeProfileId: selectedId,
          });
          versions.set(selectedId, status?.version ?? null);
        }
        const sourceVersion = inspection.versions.find((v) => v.profileId === profileId)?.version;
        for (const [name, version] of [
          [profileId, sourceVersion],
          [selectedId, versions.get(selectedId)],
        ] as const)
          if (!minimum || !compareRuntimeVersion(version ?? null, minimum)?.supported)
            review.blockers.push(
              problem(
                member.title,
                `Profile ${name} needs ${kind} ${minimum} or later.`,
                "Update the runtime.",
              ),
            );
      }
      if (!catalogs.has(selectedId)) {
        const { models } = yield* target.link.runner.invoke("runtimeQuery.loadRuntimeCatalog", {
          input: {
            workspaceId,
            runnerId: targetId,
            runtimeKind: kind,
            runtimeProfileId: selectedId,
            workingDirectory: prepared ? destination.directory : targetConfig.repoPath,
            modelsOnly: true,
          },
        });
        catalogs.set(selectedId, models);
      }
      const models = catalogs.get(selectedId);
      if (models?.status !== "available") {
        review.blockers.push(
          problem(
            member.title,
            "Cannot read models on " +
              selectedId +
              ". " +
              (models?.status === "failed" ? models.message : "Check the runtime."),
            "Retry or select another profile.",
          ),
        );
        continue;
      }
      const { catalog } = models;
      const replacement = replacements.get(member.memberId);
      const compatible = (model: TransferModel | null) =>
        model && !transferModelProblem(catalog, selectedId, model, member.agent, !!member.parentId);
      let selected = member.model;
      if (compatible(selected)) {
        if (replacement) return yield* invalid("Keep the compatible model for " + member.title);
      } else {
        selected = replacement && compatible(replacement) ? replacement : null;
      }
      const issue = selected
        ? null
        : problem(
            member.title,
            `Incompatible model on ${selectedId}.`,
            "Select a compatible model or another profile.",
          );
      review.models.push({
        memberId: member.memberId,
        sourceProfileId: profileId,
        targetProfileId: selectedId,
        current: member.model,
        selected,
        selectedModelName: selected ? findCatalogModel(catalog, selected)?.modelName : undefined,
        problem: issue,
      });
      if (issue) review.blockers.push(issue);
    }
    if (
      [...mappings.keys()].some((id) => !review.choices.some((c) => c.sourceProfileId === id)) ||
      [...replacements.keys()].some((id) => !members.some((m) => m.memberId === id))
    )
      return yield* invalid("Review the current members before moving.");
    for (const pair of family.handoffProfiles) {
      const from = review.choices.find((c) => c.sourceProfileId === pair.sourceRuntimeProfileId);
      const to = review.choices.find((c) => c.sourceProfileId === pair.targetRuntimeProfileId);
      if (from?.selectedId && from.selectedId === to?.selectedId)
        review.blockers.push(
          problem(
            from.sourceName + " → " + to.sourceName,
            "The two ends of this runtime handoff use the same destination profile.",
            "Choose distinct destination profiles or another runner.",
          ),
        );
    }
    if (!review.blockers.length)
      review.reviewKey = createHash("sha256")
        .update(
          JSON.stringify([
            review,
            targetId,
            source.instanceId,
            target.instanceId,
            targetConfig.actions,
            targetConfig.worktreeCopyPaths,
            targetConfig.environment,
            sourceConfig.hooks.beforeWorktreeRemoval,
            sourceConfig.environment,
            inspection.sessions.map(nativeOf),
            destination.branch,
          ]),
        )
        .digest("hex");
    return {
      review,
      family,
      ready: { source, target, inspection, destination, config: targetConfig, members },
    };
  }).pipe(Effect.mapError((e) => toHostOperationError(e, "transfer.review")));

type ReviewResult = Effect.Success<ReturnType<typeof reviewTransfer>>;
export type ReadyReview = Extract<ReviewResult, { ready: object }>;
export const isReadyReview = (result: ReviewResult): result is ReadyReview => result.ready !== null;
