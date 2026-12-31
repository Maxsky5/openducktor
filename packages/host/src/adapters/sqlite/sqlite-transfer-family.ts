import { createHash } from "node:crypto";
import type { TransferFamily, TransferMember } from "../../ports/transfer-store-port";
import { transferBasename } from "../../domain/transfer-attachment";
import {
  agentSessionUserMessagePartSchema,
  runtimeKindSchema,
  type TransferOwner,
  transferOwnerOf,
  type WorkspaceSessionExecutionTarget,
} from "@openducktor/contracts";
import type { TransferFile, TransferNative } from "@openducktor/contracts/runner-link";
import { and, eq, inArray } from "drizzle-orm";
import { Effect } from "effect";
import { z } from "zod";

import { HostValidationError } from "../../effect/host-errors";
import {
  workspaceSessions as chats,
  taskSessions as sessions,
  tasks,
  runtimeHandoffs as links,
  taskDirectMerges,
  type HostDatabaseSession,
} from "./sqlite-host-database-schema";
import { sessionMessageQueues as queues } from "./sqlite-session-message-queue-schema";
import { readEntries } from "./sqlite-session-message-queues";
import { readSideChatLink, readWorkspaceSessionChildren } from "./sqlite-side-chat-links";

import { decodeRecord } from "./sqlite-workspace-session-reads";

const invalid = (message: string) => new HostValidationError({ message });
export const parts = z.array(agentSessionUserMessagePartSchema);
const identity = (s: TransferNative) => JSON.stringify([s.kind, s.profileId, s.id]);
export const family = (db: HostDatabaseSession, request: TransferOwner) =>
  Effect.gen(function* () {
    const { workspaceId } = request;
    let owner = transferOwnerOf(request);
    const visited = new Set<string>();
    while (owner.kind === "workspace_session") {
      if (visited.has(owner.sessionId)) return yield* invalid("A chat has a circular parent link.");
      visited.add(owner.sessionId);
      const link = yield* readSideChatLink(db, owner);
      if (!link) break;
      if (link.parent.kind !== "workspace_session")
        return yield* invalid("A chat has an invalid parent.");
      owner = link.parent;
    }
    const taskId = owner.kind === "task" ? owner.taskId : null;
    const ids: string[] = [];
    if (owner.kind === "workspace_session") {
      ids.push(owner.sessionId);
      for (const l of yield* readWorkspaceSessionChildren(db, owner))
        if (l.child.kind === "workspace_session") ids.push(l.child.sessionId);
    }
    const members = new Map<string, TransferMember>();
    let title: string,
      runnerId: string,
      sourceTarget: WorkspaceSessionExecutionTarget | undefined,
      origin: TransferFamily["origin"] = null;
    let comparison: import("@openducktor/contracts").GitTargetBranch | null = null;
    const add = (row: typeof sessions.$inferSelect | typeof chats.$inferSelect) => {
      const kind = runtimeKindSchema.parse(row.runtimeKind);
      const draft = "id" in row && !row.externalSessionId;
      const id = row.externalSessionId ?? ("id" in row ? row.id : "");
      const native = { kind, id, profileId: row.runtimeProfileId, parentId: null };
      const memberId = draft ? "draft:" + id : identity(native);
      const model =
        row.modelProviderId && row.modelId
          ? {
              providerId: row.modelProviderId,
              modelId: row.modelId,
              ...(row.modelVariant && { variant: row.modelVariant }),
              ...(row.modelSpeed && { speed: row.modelSpeed }),
            }
          : null;
      members.set(memberId, {
        ...native,
        memberId,
        draft,
        ...("id" in row && { chatId: row.id }),
        model,
        agent: row.modelProfileId,
        title:
          "role" in row ? row.role + " · " + id : (row.manualTitle ?? row.generatedTitle ?? id),
      });
    };
    if (taskId !== null) {
      const [task] = yield* db.execute(
        (d) =>
          d
            .select()
            .from(tasks)
            .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId))),
        "transfer.task",
      );
      if (!task?.runnerId || task.status === "closed")
        return yield* invalid("Select an assigned task that is still open.");
      const [merge] = yield* db.execute(
        (d) =>
          d
            .select()
            .from(taskDirectMerges)
            .where(
              and(
                eq(taskDirectMerges.workspaceId, workspaceId),
                eq(taskDirectMerges.taskId, taskId),
              ),
            ),
        "transfer.merge",
      );
      if (merge) return yield* invalid("Publish the pending local merge before moving this task.");
      title = task.title;
      runnerId = task.runnerId;
      if (task.targetBranch)
        comparison = {
          branch: task.targetBranch,
          ...(task.targetRemote && { remote: task.targetRemote }),
        };
      const rows = yield* db.execute(
        (d) =>
          d
            .select()
            .from(sessions)
            .where(and(eq(sessions.workspaceId, workspaceId), eq(sessions.taskId, taskId))),
        "transfer.sessions",
      );
      for (const row of rows) {
        if (row.runnerId !== runnerId)
          return yield* invalid("Task sessions have different owners.");
        add(row);
      }
    } else {
      const rows = yield* db.execute(
        (d) =>
          d
            .select()
            .from(chats)
            .where(and(eq(chats.workspaceId, workspaceId), inArray(chats.id, ids))),
        "transfer.chats",
      );
      const root = rows.find((row) => row.id === ids[0]);
      if (!root || root.archivedAt !== null)
        return yield* invalid("Restore this chat before moving it.");
      const record = yield* decodeRecord(root);
      title = root.manualTitle ?? root.generatedTitle ?? root.id;
      runnerId = root.runnerId;
      sourceTarget = record.executionTarget;
      origin = root.worktreeOrigin;
      comparison = record.targetBranch ?? null;
      for (const row of rows) {
        if (row.runnerId !== runnerId || row.workingDirectory !== root.workingDirectory)
          return yield* invalid("The chat family has different execution targets.");
        add(row);
      }
    }
    const handoffs = yield* db.execute(
      (d) =>
        d
          .select()
          .from(links)
          .where(
            and(
              eq(links.workspaceId, workspaceId),
              taskId !== null ? eq(links.taskId, taskId) : inArray(links.workspaceSessionId, ids),
            ),
          ),
      "transfer.handoffs",
    );
    for (const row of handoffs)
      for (const side of ["source", "target"] as const) {
        const session = {
          kind: runtimeKindSchema.parse(row[`${side}Runtime`]),
          profileId: row[`${side}RuntimeProfileId`],
          id: row[`${side}SessionId`],
          parentId: null,
        };
        const memberId = identity(session);
        if (!members.has(memberId))
          members.set(memberId, { ...session, memberId, title: session.id, model: null });
      }
    const saved = yield* db.execute(
      (d) =>
        d
          .select()
          .from(queues)
          .where(
            and(
              eq(queues.workspaceId, workspaceId),
              eq(queues.runnerId, runnerId),
              taskId !== null ? eq(queues.taskId, taskId) : inArray(queues.workspaceSessionId, ids),
            ),
          ),
      "transfer.queues",
    );
    const files: TransferFile[] = [];
    const messages = [];
    for (const q of saved) {
      const rows = yield* readEntries(db, q);
      for (const row of rows) {
        if (row.state === "acceptance_unknown")
          return yield* invalid("Resolve or dismiss Delivery unknown before moving.");
        for (const part of parts.parse(JSON.parse(row.partsJson)))
          if (part.kind === "attachment")
            files.push({
              kind: "queue",
              submissionId: row.submissionId,
              basename: transferBasename(part.attachment.path),
            });
        messages.push(row);
      }
    }
    const snapshot: TransferFamily = {
      owner,
      ids,
      runnerId,
      title,
      sourceTarget,
      comparison,
      origin,
      members: [...members.values()],
      handoffProfiles: handoffs.map(({ sourceRuntimeProfileId, targetRuntimeProfileId }) => ({
        sourceRuntimeProfileId,
        targetRuntimeProfileId,
      })),
      queue: {
        revision: createHash("sha256")
          .update(JSON.stringify([saved, messages]))
          .digest("hex"),
        files,
      },
    };
    return { snapshot, saved, messages };
  });
