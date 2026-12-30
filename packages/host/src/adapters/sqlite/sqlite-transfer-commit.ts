import { transferSessionOwners } from "./sqlite-runtime-session-owners";
import { transferredAttachmentPath } from "../../domain/transfer-attachment";
import { copySchema, savedDelegationSchema } from "./sqlite-side-chat-links";
import { type TransferMove, type TransferReview } from "@openducktor/contracts";
import type { TransferNative } from "@openducktor/contracts/runner-link";
import { and, eq, inArray } from "drizzle-orm";
import { Effect } from "effect";

import { handoffChatKey, parseHandoffChatKey } from "../../domain/handoff-chat-key";
import { HostValidationError } from "../../effect/host-errors";
import {
  workspaceSessions as chats,
  taskSessions as sessions,
  tasks,
  sideChats,
  runtimeHandoffs as links,
  sessionSnoozes as snoozes,
  agentSessionTurns as turns,
  type HostDatabaseSession,
} from "./sqlite-host-database-schema";
import {
  sessionMessageQueues as queues,
  sessionMessageQueueEntries as entries,
} from "./sqlite-session-message-queue-schema";

import { family, parts, type TransferFamily, type TransferMember } from "./sqlite-transfer-family";
const invalid = (message: string) => new HostValidationError({ message });
export type TransferCommit = {
  review: TransferReview;
  expected: TransferFamily;
  native: TransferNative[];
  paths: ReadonlyMap<string, string>;
};

export const rebind = (
  tx: HostDatabaseSession,
  move: TransferMove,
  { review, expected, native, paths }: TransferCommit,
) =>
  Effect.gen(function* () {
    const current = yield* family(tx, move);
    if (
      JSON.stringify(current) !== JSON.stringify(expected) ||
      current.runnerId !== move.sourceRunnerId ||
      !review.worktree
    )
      return yield* invalid(
        "Ownership, members or queued messages changed. Review the move again.",
      );
    const { owner, ids, runnerId: source } = current;
    const workspaceId = move.workspaceId;
    const runnerId = move.targetRunnerId,
      workingDirectory = review.worktree.targetDirectory;
    if (native.length) {
      const [conflict] = yield* transferSessionOwners(
        tx,
        runnerId,
        native.map((session) => session.id),
      );
      if (conflict)
        return yield* invalid(
          "The target now owns session " + conflict.externalSessionId + ". Review the move again.",
        );
    }
    const selections = new Map(review.models.map((choice) => [choice.memberId, choice]));
    const selection = (m: TransferMember) => selections.get(m.memberId);
    const profile = (id: string) =>
      review.choices.find((c) => c.sourceProfileId === id)?.selectedId;
    if (owner.kind === "task")
      yield* tx.execute(
        (d) =>
          d
            .update(tasks)
            .set({ runnerId })
            .where(
              and(
                eq(tasks.workspaceId, workspaceId),
                eq(tasks.id, owner.taskId),
                eq(tasks.runnerId, source),
              ),
            ),
        "transfer.assign",
      );
    for (const member of current.members) {
      const choice = selection(member);
      if (!choice?.selected) return yield* invalid("Choose a compatible model for " + member.title);
      const { providerId, modelId, variant, speed } = choice.selected;
      const update = {
        runnerId,
        workingDirectory,
        runtimeProfileId: choice.targetProfileId,
        modelRuntimeKind: member.kind,
        modelProviderId: providerId,
        modelId,
        modelVariant: variant ?? null,
        modelSpeed: speed ?? null,
      };
      if (owner.kind === "task")
        yield* tx.execute(
          (d) =>
            d
              .update(sessions)
              .set(update)
              .where(
                and(
                  eq(sessions.workspaceId, workspaceId),
                  eq(sessions.taskId, owner.taskId),
                  eq(sessions.runtimeKind, member.kind),
                  eq(sessions.externalSessionId, member.id),
                ),
              ),
          "transfer.session",
        );
      else if (member.chatId) {
        const id = member.chatId;
        const target = review.worktree;
        yield* tx.execute(
          (d) =>
            d
              .update(chats)
              .set({
                ...update,
                executionKind: "local_worktree",
                worktreeState: "present",
                worktreeOrigin: id === owner.sessionId ? "created_for_session" : null,
                branchName: target.destinationBranch,
                targetBranch: target.comparison?.branch ?? null,
                targetRemote: target.comparison?.remote ?? null,
              })
              .where(
                and(
                  eq(chats.workspaceId, workspaceId),
                  eq(chats.id, id),
                  eq(chats.runnerId, source),
                ),
              ),
          "transfer.chat",
        );
      }
    }
    const handoffs = yield* tx.execute(
      (d) =>
        d
          .select()
          .from(links)
          .where(
            and(
              eq(links.workspaceId, workspaceId),
              owner.kind === "task"
                ? eq(links.taskId, owner.taskId)
                : inArray(links.workspaceSessionId, ids),
            ),
          ),
      "transfer.links",
    );
    for (const row of handoffs)
      yield* tx.execute(
        (d) =>
          d
            .update(links)
            .set({
              runnerId,
              workingDirectory,
              sourceRuntimeProfileId: profile(row.sourceRuntimeProfileId)!,
              targetRuntimeProfileId: profile(row.targetRuntimeProfileId)!,
            })
            .where(
              and(
                eq(links.workspaceId, workspaceId),
                eq(links.runnerId, source),
                eq(links.targetRuntime, row.targetRuntime),
                eq(links.targetSessionId, row.targetSessionId),
              ),
            ),
        "transfer.link",
      );
    {
      const changeKey = (value: string) => {
        const chat = parseHandoffChatKey(value);
        if (chat.kind === "task_session") chat.first.workingDirectory = workingDirectory;
        return handoffChatKey(chat);
      };
      const rows = yield* tx.execute(
        (d) =>
          d
            .select()
            .from(sideChats)
            .where(
              and(
                eq(sideChats.workspaceId, workspaceId),
                owner.kind === "task"
                  ? eq(sideChats.taskId, owner.taskId)
                  : inArray(sideChats.workspaceSessionId, ids),
              ),
            ),
        "transfer.children",
      );
      for (const row of rows) {
        if (row.delegation && !savedDelegationSchema.safeParse(row.delegation).success)
          return yield* invalid("Review the permissions of child " + row.id);
        const copy = row.copy === null ? null : copySchema.parse(row.copy);
        if (copy) {
          const ref = "source" in copy.context ? copy.context.source : copy.context.member;
          ref.workingDirectory = workingDirectory;
          if (ref.runtimeProfileId) {
            const next = profile(ref.runtimeProfileId);
            if (!next) return yield* invalid("Review the profile of child " + row.id);
            ref.runtimeProfileId = next;
          }
        }
        yield* tx.execute(
          (d) =>
            d
              .update(sideChats)
              .set({ copy, parentKey: changeKey(row.parentKey), childKey: changeKey(row.childKey) })
              .where(and(eq(sideChats.workspaceId, workspaceId), eq(sideChats.id, row.id))),
          "transfer.child",
        );
      }
      if (owner.kind === "task")
        for (const row of yield* tx.execute(
          (d) =>
            d
              .select()
              .from(snoozes)
              .where(and(eq(snoozes.workspaceId, workspaceId), eq(snoozes.taskId, owner.taskId))),
          "transfer.snoozes",
        ))
          yield* tx.execute(
            (d) =>
              d
                .update(snoozes)
                .set({ chatKey: changeKey(row.chatKey) })
                .where(and(eq(snoozes.workspaceId, workspaceId), eq(snoozes.chatKey, row.chatKey))),
            "transfer.snooze",
          );
    }
    for (const s of native)
      yield* tx.execute(
        (d) =>
          d
            .update(turns)
            .set({ runnerId })
            .where(
              and(
                eq(turns.runnerId, source),
                eq(turns.workspaceId, workspaceId),
                eq(turns.runtimeKind, s.kind),
                eq(turns.externalSessionId, s.id),
              ),
            ),
        "transfer.turn",
      );
    for (const q of current.saved) {
      if (!native.some((s) => s.id === q.externalSessionId && s.kind === q.runtimeKind))
        return yield* invalid(
          "Reattach the session for queue " + q.externalSessionId + " before moving.",
        );
      yield* tx.execute(
        (d) => d.insert(queues).values({ ...q, runnerId, workingDirectory }),
        "transfer.queue",
      );
      for (const message of current.messages.filter(
        (m) => m.runtimeKind === q.runtimeKind && m.externalSessionId === q.externalSessionId,
      )) {
        if (message.state !== "queued") return yield* invalid("Wait for pending sends to finish.");
        const content = parts.parse(JSON.parse(message.partsJson));
        for (const part of content)
          if (part.kind === "attachment") {
            const target = transferredAttachmentPath(
              paths,
              message.submissionId,
              part.attachment.path,
            );
            if (!target) return yield* invalid("A queue attachment did not arrive.");
            part.attachment.path = target;
          }
        yield* tx.execute(
          (d) =>
            d
              .update(entries)
              .set({ runnerId, workingDirectory, partsJson: JSON.stringify(content) })
              .where(eq(entries.submissionId, message.submissionId)),
          "transfer.entry",
        );
      }
      yield* tx.execute(
        (d) =>
          d
            .delete(queues)
            .where(
              and(
                eq(queues.runnerId, source),
                eq(queues.workspaceId, workspaceId),
                eq(queues.workingDirectory, q.workingDirectory),
                eq(queues.runtimeKind, q.runtimeKind),
                eq(queues.externalSessionId, q.externalSessionId),
              ),
            ),
        "transfer.oldQueue",
      );
    }
  });
