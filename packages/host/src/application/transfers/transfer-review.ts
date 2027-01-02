import {
  runnerSupportsWorkspace,
  RUNNER_TRANSFER_CAPABILITY,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeDescriptor,
  type RuntimeKind,
  transferOwnerKey,
  type TransferReview,
  type TransferReviewInput,
  type TransferModel,
  type AgentRuntimeCatalog,
} from "@openducktor/contracts";
import { RUNNER_STREAMS, RUNNER_DURABLE_JOURNAL } from "@openducktor/contracts/runner-link";
import { compareRuntimeVersion, findCatalogModel } from "@openducktor/core";
import { Effect } from "effect";
import { toHostOperationError } from "../../effect/host-errors";
import { withRunner } from "../../ports/runner-registry-port";
import { transferModelProblem } from "../agent-sessions/transferred-launch";
import type { TransferDependencies } from "./transfer-dependencies";
import { nativeOf } from "./transfer-place";
import { invalid, problem } from "./transfer-problem";
import { openFolderPlace } from "./transfer-folder";
import { openWorktreePlace } from "./transfer-worktree";

const runtimes: Record<RuntimeKind, RuntimeDescriptor> = RUNTIME_DESCRIPTORS_BY_KIND;

export const reviewTransfer = (
  services: TransferDependencies,
  input: TransferReviewInput,
  prepared?: string,
) =>
  Effect.gen(function* () {
    const registry = services.runners.registry;
    const store = services.store;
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
        ) ||
        !runnerSupportsWorkspace(row, workspaceId)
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
    const openPlace =
      family.sourceTarget?.kind === "session_folder" ? openFolderPlace : openWorktreePlace;
    const targetLabel = runners.find((r) => r.runnerId === targetId)?.displayName ?? targetId;
    const place = yield* openPlace(services, { family, source, target, targetLabel });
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
    const members = family.members.map((m) => ({ ...m }));
    const sessions = members.filter((m) => !m.draft).map(nativeOf);
    const inspection = yield* source.link.runner.invoke("transfer.inspect", {
      ...owner,
      side: "source",
      sessions,
      profileIds: [...new Set(sessions.map((m) => m.profileId))],
      branch: null,
      childIds: family.ids.slice(1),
      ...place.sourceInspection,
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
    const { destination, copy } = yield* place.review({ review, inspection, prepared });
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
        // The query applies the choices of the server also for an older target.
        const { models } = yield* withRunner(
          target,
          services.queries.loadRuntimeCatalog({
            workspaceId,
            runnerId: targetId,
            runtimeKind: kind,
            runtimeProfileId: selectedId,
            workingDirectory: prepared ? destination.directory : place.catalogDirectory,
            modelsOnly: true,
          }),
        );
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
      review.reviewKey = services.reviewKey(
        JSON.stringify([
          review,
          targetId,
          source.instanceId,
          target.instanceId,
          place.settingsKey,
          inspection.sessions.map(nativeOf),
          destination.branch,
        ]),
      );
    return {
      review,
      family,
      ready: {
        source,
        target,
        inspection,
        copy,
        members,
      },
    };
  }).pipe(Effect.mapError((e) => toHostOperationError(e, "transfer.review")));

type ReviewResult = Effect.Success<ReturnType<typeof reviewTransfer>>;
export type ReadyReview = Extract<ReviewResult, { ready: object }>;
export const isReadyReview = (result: ReviewResult): result is ReadyReview => result.ready !== null;
