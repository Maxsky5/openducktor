import type { AgentSessionLiveSnapshot } from "@openducktor/contracts";
import {
  type AgentSessionCollection,
  emptyAgentSessionCollection,
  getAgentSession,
  replaceAgentSession,
} from "../sessions/agent-session-collection";
import { buildAgentSessionLiveCollection } from "../sessions/agent-orchestrator/session-read-model/agent-session-live-projection";
import type { AgentSessionIdentity } from "../types/agent-orchestrator";
import { createLiveSessionSnapshot } from "./agent-session-live-fixture";
import { TEST_RUNNER_ID } from "./runner-fixture";
import { createAgentSessionFixture } from "./shared-test-fixtures";

export const liveScope = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace-1" } as const;
export const workingDirectory = "/repo/worktree";

export const snapshot = (
  externalSessionId: string,
  overrides: Partial<AgentSessionLiveSnapshot> = {},
): AgentSessionLiveSnapshot =>
  createLiveSessionSnapshot(
    { ...liveScope, runtimeKind: "codex", workingDirectory, externalSessionId },
    { title: `Session ${externalSessionId}`, ...overrides },
  );

export const identity = (
  externalSessionId: string,
  overrides: Partial<AgentSessionIdentity> = {},
): AgentSessionIdentity => ({
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  workingDirectory,
  externalSessionId,
  ...overrides,
});

/** Registers each root of the snapshots, then builds the live collection from them. */
export const buildLiveCollection = ({
  current = emptyAgentSessionCollection(),
  snapshots,
}: {
  current?: AgentSessionCollection;
  snapshots: AgentSessionLiveSnapshot[];
}) => {
  let registered = current;
  for (const liveSession of snapshots) {
    if (liveSession.parentExternalSessionId !== undefined) {
      continue;
    }
    const sessionIdentity = identity(liveSession.ref.externalSessionId, {
      runtimeKind: liveSession.ref.runtimeKind,
      workingDirectory: liveSession.ref.workingDirectory,
    });
    if (getAgentSession(registered, sessionIdentity)) {
      continue;
    }
    registered = replaceAgentSession(
      registered,
      createAgentSessionFixture({
        ...sessionIdentity,
        sessionAssociation: liveSession.repositoryScope ?? { kind: "unbound" },
        status: "idle",
        startedAt: liveSession.startedAt,
        title: liveSession.title,
      }),
    );
  }
  return buildAgentSessionLiveCollection({ current: registered, snapshots });
};
