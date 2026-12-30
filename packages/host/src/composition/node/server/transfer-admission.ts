import { transferAttachmentKey, transferBasename } from "../../../domain/transfer-attachment";
import {
  type LaunchTransfer,
  requireTransferredModel,
  transferredProfile,
} from "../../../application/agent-sessions/transferred-launch";
import { createTransferWrites } from "./transfer-writes";
import type { NodeServerServices } from "./node-server-handlers";
import { selectedRunnerId, withRunner } from "../../../ports/runner-registry-port";
import type { SubagentTools } from "../../../application/mcp/odt-mcp-bridge-subagent-tools";
import { Deferred, Effect, Exit } from "effect";
import {
  type AgentSessionModelSelection,
  runtimeKindSchema,
  runtimeProfileIdSchema,
  agentModelSelectionSchema,
  agentSessionModelSelectionSchema,
  type AgentMessageQueueSnapshot,
  type AgentSessionLiveRef,
  type TransferMove,
  type TransferOwner,
  transferOwnerKey,
  type TransferStartInput,
  type HostCommandInputRecord,
  type HostCommandName,
  isHostReadCommand,
  hostCommandInputRecordSchema,
  agentSessionUserMessagePartSchema,
} from "@openducktor/contracts";
import type { TransferFile } from "@openducktor/contracts/runner-link";
import { resourceScope } from "../../../interface/runner-link/server/resource-scope";
import { invalid, type ReadyReview } from "./transfer-review";
import type { HostError } from "../../../effect/host-errors";
export type Active = {
  move: TransferMove;
  input: TransferStartInput;
  review: ReadyReview;
  refs: AgentSessionLiveRef[];
  cancel: Deferred.Deferred<void>;
  files: Map<string, string>;
  launches: Map<string, HostCommandInputRecord>;
  cancelStarts: Map<string, () => void>;
  done: Deferred.Deferred<void>;
  tail: Deferred.Deferred<void>;
  inserted: Set<string>;
  submissions: Set<Deferred.Deferred<void>>;
  switching: boolean;
};

function* attachments(args: HostCommandInputRecord) {
  const field = args.question ? "question" : "instruction";
  const message = hostCommandInputRecordSchema.safeParse(args[field]).data;
  const parts = agentSessionUserMessagePartSchema.array().safeParse(message?.parts ?? args.parts);
  if (!parts.success) return;
  if (message) args[field] = { ...message, parts: parts.data };
  else args.parts = parts.data;
  for (const part of parts.data)
    if (part.kind === "attachment")
      yield { item: part.attachment, basename: transferBasename(part.attachment.path) };
}
export function launchFiles(active: Pick<Active, "launches" | "files">) {
  const keys: TransferFile[] = [];
  for (const [attemptId, args] of active.launches) {
    for (const { basename } of attachments(args))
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
  args: HostCommandInputRecord,
) {
  return Effect.gen(function* () {
    for (const { item, basename } of attachments(args)) {
      const path = files.get(transferAttachmentKey(id, basename));
      if (!path)
        return yield* invalid(
          "Missing attachment receipt for " + basename + ". Check the runner move.",
        );
      item.path = path;
    }
    const records = [args];
    const sourceProfile = (item: HostCommandInputRecord) =>
      runtimeProfileIdSchema.safeParse(item.runtimeProfileId).data ??
      refs.find(
        (ref) =>
          ref.runtimeKind === item.runtimeKind &&
          ref.externalSessionId === (item.externalSessionId ?? item.parentExternalSessionId),
      )?.runtimeProfileId;
    let requested: AgentSessionModelSelection | undefined;
    for (const item of records) {
      for (const field of [
        "owner",
        "sourceSession",
        "policy",
        "decision",
        "expectedActive",
        "first",
        "parent",
        "target",
        "chat",
        "sessionRef",
        "ref",
        "existingWorktree",
      ]) {
        const child = hostCommandInputRecordSchema.safeParse(item[field]);
        if (child.success) {
          item[field] = child.data;
          records.push(child.data);
        }
      }
      if (item.runnerId === move.sourceRunnerId) item.runnerId = move.targetRunnerId;
      for (const field of ["workingDirectory", "targetWorkingDirectory", "sourceWorkingDirectory"])
        if (item[field] === sourceDirectory) item[field] = transfer.workingDirectory;

      const kind = runtimeKindSchema.safeParse(item.runtimeKind).data;
      const source = hostCommandInputRecordSchema.safeParse(item.sourceSession).data;
      const inherited = source ? sourceProfile(source) : sourceProfile(item);
      let profile = inherited;
      for (const field of ["selectedModel", "model", "destination"]) {
        const schema =
          field === "selectedModel" ? agentSessionModelSelectionSchema : agentModelSelectionSchema;
        const model = schema.safeParse(item[field]).data;
        if (!model) continue;
        const runtimeKind = model.runtimeKind ?? kind;
        if (!runtimeKind) return yield* invalid("Select a runtime for the held launch.");
        const id = model.runtimeProfileId ?? inherited;
        if (kind === runtimeKind) profile ??= id;
        const runtimeProfileId = yield* transferredProfile(transfer, runtimeKind, id);
        requested = { ...model, runtimeKind, runtimeProfileId };
        item[field] = requested;
      }
      if (kind) item.runtimeProfileId = yield* transferredProfile(transfer, kind, profile);
    }
    return requested;
  });
}
function belongs(
  a: Active,
  scope: ReturnType<typeof resourceScope>,
  args?: HostCommandInputRecord,
) {
  const m = a.move;
  if (!scope.workspaceIds.has(m.workspaceId)) return false;
  if (m.kind === "task" && m.taskId === scope.taskId) return true;
  if (scope.sessionId && a.review.family.ids.includes(scope.sessionId)) return true;
  return (
    !!args &&
    a.refs.some(
      (r) =>
        r.externalSessionId === args.externalSessionId &&
        r.workingDirectory === args.workingDirectory,
    )
  );
}
export function createTransferAdmission(
  services: NodeServerServices,
  gate: import("../../../effect/serial-gate").SerialGate,
  running: Map<string, Active>,
  queues: (scope: { runnerId: string; workspaceId: string }) => AgentMessageQueueSnapshot[],
  publish: (m: TransferOwner) => Effect.Effect<void, HostError>,
) {
  const writes = createTransferWrites(services, running);
  const starting = new Set<{
    id: string;
    scope: ReturnType<typeof resourceScope>;
    done: Deferred.Deferred<void>;
  }>();
  const earlierStarts = (active: Active) =>
    [...starting].filter(({ scope }) => belongs(active, scope));
  const trackStart = (scope: ReturnType<typeof resourceScope>) => {
    const start = { id: crypto.randomUUID(), scope, done: Deferred.makeUnsafe<void>() };
    return Effect.acquireRelease(
      Effect.sync(() => starting.add(start)),
      () => {
        starting.delete(start);
        return Deferred.succeed(start.done, undefined);
      },
    );
  };
  const reserve = (a: Active, label: string, id: string, args?: HostCommandInputRecord) => {
    const m = a.move;
    return gate.run(
      transferOwnerKey(m),
      Effect.gen(function* () {
        if (m.decision)
          return yield* invalid("The move has ended. Reopen the session on its current runner.");
        const earlier = new Set(
          args
            ? queues({ runnerId: m.sourceRunnerId, workspaceId: m.workspaceId }).flatMap((q) =>
                q.entries.map((e) => e.submissionId),
              )
            : [],
        );
        const previous = a.tail;
        const ready = Deferred.makeUnsafe<void>();
        a.tail = ready;
        if (args) a.launches.set(id, args);
        m.held.push({
          kind: label === "agent_session_message_submit" ? "message" : "launch",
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
          yield* waitForTransferOwner(services.ports.runners, runnerId);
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
  const guard = (command: HostCommandName, args: HostCommandInputRecord) =>
    Effect.gen(function* () {
      if (command.startsWith("runner_transfer") || isHostReadCommand(command)) return;
      if (/^(git_|filesystem_|workspace_file|terminal_create)/.test(command)) {
        yield* writes.admit(command, args);
        return;
      }
      const startsWork =
        [
          "agent_session_workflow_launch",
          "agent_session_workflow_fork",
          "agent_session_workflow_start",
          "agent_session_control_fork",
          "agent_session_control_resume",
          "agent_session_control_start",
          "workspace_session_start",
          "workspace_session_launch",
          "workspace_session_fork",
          "side_chat_start",
          "agent_chat_handoff_send",
        ].includes(command) ||
        (command === "agent_session_goal_control" && args.action === "resume");

      const scope = resourceScope(args);
      for (const a of running.values()) {
        const m = a.move;
        if (m.decision || !belongs(a, scope, args)) continue;
        if (command === "task_apply_event" || command === "workspace_session_archive")
          return yield* invalid("This work is moving. Cancel the move before making this change.");
        const message = command === "agent_session_message_submit";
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
        if (message || startsWork) {
          const id = crypto.randomUUID();
          const reservation = yield* reserve(a, command, id, args);
          yield* Effect.addFinalizer(() => reservation.release);
          const { transfer } = yield* reservation.wait;
          if (transfer) {
            const requested = yield* rebindLaunch(
              transfer,
              a,
              a.review.review.worktree!.sourceDirectory,
              id,
              args,
            );
            // Workflow launches check the resolved decision in the task launch lane.
            if (requested && command !== "agent_session_workflow_launch") {
              const scope = { runnerId: m.targetRunnerId, workspaceId: m.workspaceId };
              const runner = yield* services.ports.runners.registry.resolve(scope);
              yield* withRunner(
                runner,
                requireTransferredModel(
                  services.taskSessions.agentRuntimeQueries,
                  scope,
                  transfer,
                  requested,
                ),
              );
            }
            return { earlier: reservation.earlier, inserted: a.inserted, transfer };
          }
          return { earlier: reservation.earlier, inserted: a.inserted };
        }
      }
      if (startsWork) yield* trackStart(scope);
    });
  const holdAutomatic = (request: { runnerId: string; taskId: string; workspaceId: string }) =>
    Effect.gen(function* () {
      const args = {
        runnerId: request.runnerId,
        taskId: request.taskId,
        workspaceId: request.workspaceId,
      };
      const position = yield* guard("agent_session_workflow_launch", args);
      return { runnerId: args.runnerId, position };
    });
  const startSubagent: SubagentTools["odt_start_subagent"] = (caller, input) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { owner, workspaceId } = caller;
        const runnerId = yield* selectedRunnerId;
        const scope = resourceScope({
          workspaceId,
          ...(owner.kind === "task" ? { taskId: owner.taskId } : { sessionId: owner.sessionId }),
        });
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
  runners: Pick<NodeServerServices["ports"]["runners"], "subscribe" | "registry">,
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
