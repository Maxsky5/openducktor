import type { OpencodeShownSession } from "@openducktor/adapters-opencode-sdk";
import type { AgentSessionLiveRef, RunnerWorkspaceRef } from "@openducktor/contracts";
import { isInRunnerWorkspace } from "../../application/agent-sessions/runner-workspace-scope";
import { liveSessionRefKey } from "./live-session-ref";
import type { OpenCodeLiveSession } from "./opencode-live-session-state-policy";

/** Tracks the sessions whose snapshot has a full source and every signal after it. */
export const createOpenCodeCurrentSessions = () => {
  const currentKeys = new Set<string>();
  return {
    mark: (ref: AgentSessionLiveRef): void => {
      currentKeys.add(liveSessionRefKey(ref));
    },
    lose: (ref: AgentSessionLiveRef): void => {
      currentKeys.delete(liveSessionRefKey(ref));
    },
    /** What the host shows for each current session of the workspace, by external session ID. */
    shown: (
      scope: RunnerWorkspaceRef,
      sessions: Iterable<OpenCodeLiveSession>,
      nativeRequestId: (occurrenceId: string) => string,
    ): ReadonlyMap<string, OpencodeShownSession> =>
      new Map(
        [...sessions]
          .filter(
            ({ snapshot }) =>
              isInRunnerWorkspace(snapshot.ref, scope) &&
              currentKeys.has(liveSessionRefKey(snapshot.ref)),
          )
          .map(({ runtimeActivity, snapshot }) => [
            snapshot.ref.externalSessionId,
            {
              running: runtimeActivity !== "idle",
              approvals: snapshot.pendingApprovals.map(({ requestId }) =>
                nativeRequestId(requestId),
              ),
            },
          ]),
      ),
    clear: (): void => currentKeys.clear(),
  };
};
