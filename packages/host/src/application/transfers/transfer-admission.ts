import { transferAttachmentKey, transferBasename } from "../../domain/transfer-attachment";
import {
  type LaunchTransfer,
  requireTransferredModel,
  transferredProfile,
} from "../agent-sessions/transferred-launch";
import { createTransferWrites } from "./transfer-writes";
import type { TransferDependencies } from "./transfer-dependencies";
import { selectedRunnerId, withRunner } from "../../ports/runner-registry-port";
import type { SubagentTools } from "../mcp/odt-mcp-bridge-subagent-tools";
import { Deferred, Effect, Exit } from "effect";
import {
  type AgentSessionModelSelection,
  type AgentSessionUserMessagePart,
  type AgentMessageQueueSnapshot,
  type AgentSessionLiveRef,
  type TransferMove,
  type TransferOwner,
  transferOwnerKey,
  type TransferStartInput,
} from "@openducktor/contracts";
import type { TransferFile } from "@openducktor/contracts/runner-link";
import type { HeldLaunch, TransferScope, TransferIntent } from "./transfer-intent";
import { invalid } from "./transfer-problem";
import { sourceDirectoryOf } from "./transfer-place";
import type { ReadyReview } from "./transfer-review";
import type { HostError } from "../../effect/host-errors";
export type Active = {
  move: TransferMove;
  input: TransferStartInput;
  review: ReadyReview;
  refs: AgentSessionLiveRef[];
  cancel: Deferred.Deferred<void>;
  files: Map<string, string>;
  launches: Map<string, AgentSessionUserMessagePart[]>;
  cancelStarts: Map<string, () => void>;
  done: Deferred.Deferred<void>;
  tail: Deferred.Deferred<void>;
  inserted: Set<string>;
  submissions: Set<Deferred.Deferred<void>>;
  switching: boolean;
};

function* attachments(parts: AgentSessionUserMessagePart[] = []) {
  for (const part of parts)
    if (part.kind === "attachment")
      yield { item: part.attachment, basename: transferBasename(part.attachment.path) };
}
export function launchFiles(active: Pick<Active, "launches" | "files">) {
  const keys: TransferFile[] = [];
  for (const [attemptId, parts] of active.launches) {
    for (const { basename } of attachments(parts))
      if (!active.files.has(transferAttachmentKey(attemptId, basename)))
        keys.push({ kind: "launch", attemptId, basename });
  }
  return keys;
}
export function rebindLaunchFile(
  active: Pick<Active, "files">,
  key: Extract<TransferFile, { kind: "launch" }>,
  path: string,
) {
  active.files.set(transferAttachmentKey(key.attemptId, key.basename), path);
}
export function rebindLaunch(
  transfer: LaunchTransfer,
  {
    move,
    refs,
    files,
  }: Pick<Active, "refs" | "files"> & {
    move: Pick<TransferMove, "sourceRunnerId" | "targetRunnerId">;
  },
  sourceDirectory: string,
  id: string,
  launch: HeldLaunch,
) {
  return Effect.gen(function* () {
    for (const { item, basename } of attachments(launch.parts)) {
      const path = files.get(transferAttachmentKey(id, basename));
      if (!path)
        return yield* invalid(
          "Missing attachment receipt for " + basename + ". Check the runner move.",
        );
      item.path = path;
    }
    const { runner, session, related = [], directory, model } = launch;
    if (runner?.runnerId === move.sourceRunnerId) runner.runnerId = move.targetRunnerId;
    for (const entry of [session, ...related, directory]) {
      if (!entry) continue;
      if (entry.workingDirectory === sourceDirectory)
        entry.workingDirectory = transfer.workingDirectory;
      if (entry.sourceWorkingDirectory === sourceDirectory)
        entry.sourceWorkingDirectory = transfer.workingDirectory;
      if (entry.targetWorkingDirectory === sourceDirectory)
        entry.targetWorkingDirectory = transfer.workingDirectory;
    }
    const sourceProfile = (item: NonNullable<HeldLaunch["session"]>) =>
      item.runtimeProfileId ??
      refs.find(
        (ref) =>
          ref.runtimeKind === item.runtimeKind &&
          ref.externalSessionId === (item.externalSessionId ?? item.parentExternalSessionId),
      )?.runtimeProfileId;
    let requested: AgentSessionModelSelection | undefined;
    const inherited = session && sourceProfile(session);
    if (model) {
      const runtimeKind = model.runtimeKind ?? session?.runtimeKind;
      if (!runtimeKind) return yield* invalid("Select a runtime for the held launch.");
      const runtimeProfileId = yield* transferredProfile(
        transfer,
        runtimeKind,
        model.runtimeProfileId ?? inherited,
      );
      requested = { ...model, runtimeKind, runtimeProfileId };
      Object.assign(model, requested);
    }
    if (session)
      session.runtimeProfileId =
        inherited === undefined && requested?.runtimeKind === session.runtimeKind
          ? requested.runtimeProfileId
          : yield* transferredProfile(transfer, session.runtimeKind, inherited);
    for (const item of related)
      item.runtimeProfileId = yield* transferredProfile(
        transfer,
        item.runtimeKind,
        sourceProfile(item),
      );
    launch.apply?.();
    return requested;
  });
}
function belongs(a: Active, scope: TransferScope) {
  const m = a.move;
  if (!scope.workspaceIds.has(m.workspaceId)) return false;
  if (m.kind === "task" && m.taskId === scope.taskId) return true;
  if (scope.sessionId && a.review.family.ids.includes(scope.sessionId)) return true;
  return (
    !!scope.externalSessionId &&
    a.refs.some(
      (r) =>
        r.externalSessionId === scope.externalSessionId &&
        r.workingDirectory === scope.workingDirectory,
    )
  );
}
export function createTransferAdmission(
  services: TransferDependencies,
  gate: import("../../effect/serial-gate").SerialGate,
  running: Map<string, Active>,
  queues: (scope: { runnerId: string; workspaceId: string }) => AgentMessageQueueSnapshot[],
  publish: (m: TransferOwner) => Effect.Effect<void, HostError>,
) {
  const writes = createTransferWrites(services, running);
  const starting = new Set<{
    id: string;
    scope: TransferScope;
    done: Deferred.Deferred<void>;
  }>();
  const earlierStarts = (active: Active) =>
    [...starting].filter(({ scope }) => belongs(active, scope));
  const trackStart = (scope: TransferScope) => {
    const start = { id: crypto.randomUUID(), scope, done: Deferred.makeUnsafe<void>() };
    return Effect.acquireRelease(
      Effect.sync(() => starting.add(start)),
      () => {
        starting.delete(start);
        return Deferred.succeed(start.done, undefined);
      },
    );
  };
  const reserve = (
    a: Active,
    label: string,
    id: string,
    launch?: HeldLaunch,
    kind: "launch" | "message" = "launch",
  ) => {
    const m = a.move;
    return gate.run(
      transferOwnerKey(m),
      Effect.gen(function* () {
        if (m.decision)
          return yield* invalid("The move has ended. Reopen the session on its current runner.");
        const earlier = new Set(
          launch
            ? queues({ runnerId: m.sourceRunnerId, workspaceId: m.workspaceId }).flatMap((q) =>
                q.entries.map((e) => e.submissionId),
              )
            : [],
        );
        const previous = a.tail;
        const ready = Deferred.makeUnsafe<void>();
        a.tail = ready;
        if (launch?.parts) a.launches.set(id, launch.parts);
        m.held.push({
          kind,
          label,
          id,
          reason: "Waiting for the runner move.",
        });
        const wait = Effect.gen(function* () {
          yield* publish(m);
          yield* Deferred.await(a.done);
          yield* Deferred.await(previous);
          const committed = m.decision === "committed";
          const runnerId = committed ? m.targetRunnerId : m.sourceRunnerId;
          yield* waitForTransferOwner(services.runners, runnerId);
          const { choices, worktree } = a.review.review;
          return {
            runnerId,
            transfer: committed
              ? { choices, workingDirectory: worktree!.targetDirectory }
              : undefined,
          };
        });
        return { earlier, wait, release: Deferred.succeed(ready, undefined).pipe(Effect.asVoid) };
      }),
    );
  };
  const guard = (intent: TransferIntent) =>
    Effect.gen(function* () {
      if (intent.kind === "write") {
        yield* writes.admit(intent);
        return;
      }
      const { scope } = intent;
      for (const a of running.values()) {
        const m = a.move;
        if (m.decision || !belongs(a, scope)) continue;
        if (intent.kind === "block")
          return yield* invalid("This work is moving. Cancel the move before making this change.");
        const message = intent.kind === "message";
        if (message && !a.switching) {
          const done = Deferred.makeUnsafe<void>();
          yield* Effect.acquireRelease(
            Effect.sync(() => a.submissions.add(done)),
            () => {
              a.submissions.delete(done);
              return Deferred.succeed(done, undefined);
            },
          );
          return;
        }
        const launch = yield* intent.read;
        const id = crypto.randomUUID();
        const reservation = yield* reserve(a, intent.label, id, launch, intent.kind);
        yield* Effect.addFinalizer(() => reservation.release);
        const { transfer } = yield* reservation.wait;
        if (transfer) {
          const requested = yield* rebindLaunch(
            transfer,
            a,
            sourceDirectoryOf(a.review.review),
            id,
            launch,
          );
          // Workflow launches check the resolved decision in the task launch lane.
          if (requested && !intent.workflow) {
            const scope = { runnerId: m.targetRunnerId, workspaceId: m.workspaceId };
            const runner = yield* services.runners.registry.resolve(scope);
            yield* withRunner(
              runner,
              requireTransferredModel(services.queries, scope, transfer, requested),
            );
          }
          return { earlier: reservation.earlier, inserted: a.inserted, transfer };
        }
        return { earlier: reservation.earlier, inserted: a.inserted };
      }
      if (intent.kind === "launch") yield* trackStart(scope);
    });
  const holdAutomatic = (request: { runnerId: string; taskId: string; workspaceId: string }) =>
    Effect.gen(function* () {
      const runner = { runnerId: request.runnerId };
      const position = yield* guard({
        kind: "launch",
        scope: { taskId: request.taskId, workspaceIds: new Set([request.workspaceId]) },
        workflow: true,
        label: "agent_session_workflow_launch",
        read: Effect.succeed({ runner }),
      });
      return { runnerId: runner.runnerId, position };
    });
  const startSubagent: SubagentTools["odt_start_subagent"] = (caller, input) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { owner, workspaceId } = caller;
        const runnerId = yield* selectedRunnerId;
        const scope = {
          workspaceIds: new Set([workspaceId]),
          ...(owner.kind === "task" ? { taskId: owner.taskId } : { sessionId: owner.sessionId }),
        };
        for (const a of running.values()) {
          if (a.move.decision || !belongs(a, scope)) continue;
          if (a.move.sourceRunnerId !== runnerId)
            return yield* invalid("Reopen the parent on the source runner.");
          return yield* services.subagents.start(caller, input, (runId) =>
            reserve(a, "odt_start_subagent", runId),
          );
        }
        yield* trackStart(scope);
        return yield* services.subagents.tools.odt_start_subagent(caller, input);
      }),
    );
  return { guard, holdAutomatic, startSubagent, earlierStarts, drainWrites: writes.drain };
}

export function waitForTransferOwner(
  runners: Pick<TransferDependencies["runners"], "subscribe" | "registry">,
  runnerId: string,
) {
  return Effect.gen(function* () {
    const available = Deferred.makeUnsafe<void>();
    const check = ({ runners: rows }: import("@openducktor/contracts").RunnersListResult) => {
      const row = rows.find((candidate) => candidate.runnerId === runnerId);
      if (!row || row.status === "online" || row.status === "revoked")
        Deferred.doneUnsafe(available, Exit.void);
    };
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => runners.subscribe(check)),
      () =>
        runners.registry.list().pipe(
          Effect.tap((list) => Effect.sync(() => check(list))),
          Effect.andThen(Deferred.await(available)),
        ),
      (unsubscribe) => Effect.sync(unsubscribe),
    );
  });
}
