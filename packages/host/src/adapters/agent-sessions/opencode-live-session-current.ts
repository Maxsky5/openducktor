import type { AgentSessionLiveRef, RunnerWorkspaceRef } from "@openducktor/contracts";
import { isInRunnerWorkspace } from "../../application/agent-sessions/runner-workspace-scope";
import { liveSessionRefKey } from "./live-session-ref";
import {
  openCodeSessionAncestors,
  type OpenCodeLiveSession,
} from "./opencode-live-session-state-policy";

/** Tracks the sessions whose snapshot has a full source and every signal after it. */
export const createOpenCodeCurrentSessions = () => {
  const currentKeys = new Set<string>();
  const isCurrent = ({ snapshot }: OpenCodeLiveSession): boolean =>
    // OpenCode sends no event when an interruption ends an approval that no tool call owns.
    currentKeys.has(liveSessionRefKey(snapshot.ref)) && snapshot.pendingApprovals.length === 0;
  return {
    mark: (ref: AgentSessionLiveRef): void => {
      currentKeys.add(liveSessionRefKey(ref));
    },
    lose: (ref: AgentSessionLiveRef): void => {
      currentKeys.delete(liveSessionRefKey(ref));
    },
    /** The sessions of the workspace that are current with all their descendants. */
    list: (
      scope: RunnerWorkspaceRef,
      sessions: Iterable<OpenCodeLiveSession>,
    ): ReadonlySet<string> => {
      const inScope = [...sessions].filter(({ snapshot }) =>
        isInRunnerWorkspace(snapshot.ref, scope),
      );
      const stale = new Set(
        inScope
          .filter((session) => !isCurrent(session))
          .flatMap((session) => [session, ...openCodeSessionAncestors(inScope, session)]),
      );
      return new Set(
        inScope
          .filter((session) => !stale.has(session))
          .map(({ snapshot }) => snapshot.ref.externalSessionId),
      );
    },
    clear: (): void => currentKeys.clear(),
  };
};
