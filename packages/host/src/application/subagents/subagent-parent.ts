import { readRunnerId, type RunnerIdSource } from "../../ports/runner-registry-port";
import {
  type AgentChatRef,
  type HandoffNativeSession,
  resolveRuntimeProfileId,
} from "@openducktor/contracts";
import { agentSessionRefsEqual, agentSessionScopeForChat } from "@openducktor/core";
import { Effect } from "effect";
import { toHostOperationError } from "../../effect/host-errors";
import type { TaskReader } from "../../ports/task-repository-ports";
import type { AgentSessionLiveControlPort } from "../agent-sessions/agent-session-live-state-service";
import type { RuntimeHandoffCommandDependencies } from "../agent-sessions/runtime-handoff-command-types";
import { nativeMember } from "../agent-sessions/side-chat-context";
import type { SubagentCaller } from "../mcp/odt-mcp-bridge-subagent-tools";
import { type Conversation, invalidSubagent } from "./subagent-runs";

const stale = () =>
  invalidSubagent(
    "The parent is no longer active in this checkout. Reopen its current session and try again.",
  );

export const conversation = (
  chat: AgentChatRef,
  runnerId: string,
  member: HandoffNativeSession,
): Conversation => ({
  chat,
  target: {
    ...nativeMember(member),
    runnerId,
    workspaceId: chat.workspaceId,
    runtimeProfileId: resolveRuntimeProfileId(member.runtimeKind, member.runtimeProfileId),
    sessionScope: agentSessionScopeForChat(chat),
  },
});

export function createSubagentParents(deps: {
  runnerId: RunnerIdSource;
  tasks: Pick<TaskReader, "getTaskMetadata">;
  resolveOwner: RuntimeHandoffCommandDependencies["resolveOwner"];
  hasPendingHandoff: (chat: AgentChatRef) => boolean;
  live: Pick<AgentSessionLiveControlPort, "read">;
}) {
  const chatOf = ({ workspaceId, owner }: SubagentCaller, includeHistorical = false) =>
    Effect.gen(function* () {
      if (owner.kind === "workspace") {
        if (owner.archived && !includeHistorical) return yield* stale();
        return {
          kind: "workspace_session",
          workspaceId,
          sessionId: owner.sessionId,
        } satisfies AgentChatRef;
      }
      const { role, taskId } = owner;
      const runnerId = yield* readRunnerId(deps.runnerId);
      const { agentSessions } = yield* deps.tasks
        .getTaskMetadata({ workspaceId, taskId })
        .pipe(Effect.mapError((cause) => toHostOperationError(cause, "subagent.parent")));
      const matches = (ref: HandoffNativeSession) =>
        ref.runtimeKind === owner.runtimeKind &&
        ref.externalSessionId === owner.externalSessionId &&
        resolveRuntimeProfileId(ref.runtimeKind, ref.runtimeProfileId) === owner.runtimeProfileId;
      const candidates = agentSessions.filter(
        (item) =>
          item.runnerId === runnerId &&
          item.role === role &&
          (matches(item.handoff?.links.at(-1)?.to ?? item) ||
            (includeHistorical &&
              (matches(item) || item.handoff?.links.some(({ to }) => matches(to))))),
      );
      const roots = candidates.filter(
        (item) =>
          !agentSessions.some((source) =>
            source.handoff?.links.some(
              ({ to }) =>
                to.runtimeKind === item.runtimeKind &&
                to.externalSessionId === item.externalSessionId,
            ),
          ),
      );
      if (roots.length !== 1) return yield* stale();
      return {
        kind: "task_session",
        workspaceId,
        taskId,
        role,
        first: nativeMember(roots[0]!),
      } satisfies AgentChatRef;
    });

  const requireCurrent = (chat: AgentChatRef) =>
    Effect.gen(function* () {
      const owner = yield* deps.resolveOwner(chat);
      yield* owner.requireWritable;
      const { record, active } = owner;
      if (
        !record ||
        record.runnerId !== (yield* readRunnerId(deps.runnerId)) ||
        deps.hasPendingHandoff(chat)
      )
        return yield* stale();
      const parent = conversation(chat, record.runnerId, active);
      const { target } = parent;
      const current = yield* deps.live.read(target);
      if (
        current.type !== "live" ||
        current.session.statusUnavailableReason ||
        current.session.parentExternalSessionId ||
        !agentSessionRefsEqual(target, current.session.ref) ||
        resolveRuntimeProfileId(
          target.runtimeKind,
          current.session.runtimeProfileId ?? current.session.ref.runtimeProfileId,
        ) !== target.runtimeProfileId
      )
        return yield* stale();
      return { record, parent, current: current.session.model ?? record.selectedModel };
    });
  return {
    chatOf,
    identify: (caller: SubagentCaller) =>
      Effect.gen(function* () {
        const chat = yield* chatOf(caller);
        const { parent, current } = yield* requireCurrent(chat);
        const { target } = parent;
        const { owner } = caller;
        if (
          target.externalSessionId !== owner.externalSessionId ||
          target.runtimeKind !== owner.runtimeKind ||
          target.runtimeProfileId !== owner.runtimeProfileId
        )
          return yield* stale();
        return { parent, current };
      }),
    recheck: ({ chat, target }: Conversation) =>
      Effect.gen(function* () {
        const { parent, record } = yield* requireCurrent(chat);
        if (
          !agentSessionRefsEqual(target, parent.target) ||
          target.runtimeProfileId !== parent.target.runtimeProfileId
        )
          return yield* stale();
        return record;
      }),
  };
}
export type SubagentParents = ReturnType<typeof createSubagentParents>;
