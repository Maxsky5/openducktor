import {
  transferFileSchema,
  type TransferInspection,
  type TransferItem,
  type TransferNative,
  type TransferScope,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { CleanupPlan, SharedCleanupEntry } from "../../../ports/transfer-cleanup";
import { hasSessionWork } from "../../agent-sessions/session-foreground-readiness";
import {
  external,
  invalid,
  ref,
  type RunnerTransferDependencies,
  type TransferInput,
  type TransferResources,
} from "./runner-transfer-resources";

const sessionKey = (profileId: string, id: string): string => JSON.stringify([profileId, id]);

/** The native sessions of a move. A worktree and a session folder use the same rules. */
export const createTransferSessions = (
  { terminals, live }: Pick<RunnerTransferDependencies, "terminals" | "live">,
  { localDigest, files, native }: Pick<TransferResources, "localDigest" | "files" | "native">,
) => {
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
  /** Adds the native sessions, their terminals, and their work to an inspection. */
  const inspectSessions = (
    input: TransferInput<"transfer.inspect">,
    dir: string,
    inspection: TransferInspection,
  ) =>
    Effect.gen(function* () {
      const source = input.side === "source";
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
    });
  /** Exports the sessions of the source and plans their removal. */
  const captureSessions = (
    s: TransferScope & { sessions: TransferNative[] },
    dir: string,
    { plan, items }: { plan: CleanupPlan; items: TransferItem[] },
  ) =>
    Effect.gen(function* () {
      for (const session of s.sessions) {
        const port = yield* native(s, session);
        const { content } = yield* external(() => port.exportSession(ref(dir, session)));
        const entry: SharedCleanupEntry = {
          state: "owned",
          item: { kind: "session", session, digest: localDigest(content) },
        };
        plan.pending.unshift(entry);
        items.push({ kind: "native", session, digest: content.digest });
        for (const asset of content.assets) {
          const key = transferFileSchema.safeParse(asset);
          if (key.success && (yield* files(s).read(key.data)))
            items.push({ kind: "file", key: key.data });
        }
      }
    });
  return { requireIdle, inspectSessions, captureSessions };
};
export type TransferSessions = ReturnType<typeof createTransferSessions>;
