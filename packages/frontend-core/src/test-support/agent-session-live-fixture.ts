import { TEST_RUNNER_ID } from "./runner-fixture";
import type {
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  AgentSessionLiveSnapshot,
  AgentSessionLiveSnapshotEnvelope,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import type { HostConnection } from "../connection/host-connection";

type LiveSnapshotInput = Pick<AgentSessionLiveSnapshotEnvelope, "sessions"> &
  Partial<Omit<AgentSessionLiveSnapshotEnvelope, "type" | "sessions">>;

/** A live snapshot of one workspace. It has no message queue unless the test gives one. */
export const createLiveSnapshotEnvelope = ({
  runnerId = TEST_RUNNER_ID,
  workspaceId = "workspace-1",
  messageQueues = [],
  ...rest
}: LiveSnapshotInput): AgentSessionLiveSnapshotEnvelope => ({
  type: "snapshot",
  runnerId,
  workspaceId,
  messageQueues,
  ...rest,
});

/** One idle live session without pending input. */
export const createLiveSessionSnapshot = (
  ref: AgentSessionLiveRef,
  overrides: Partial<AgentSessionLiveSnapshot> = {},
): AgentSessionLiveSnapshot => ({
  ref,
  activity: "idle",
  title: "Session",
  startedAt: "2026-07-16T08:00:00.000Z",
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
  ...overrides,
});
type LiveStream = RunnerWorkspaceRef & { emit: (event: AgentSessionLiveEnvelope) => void };

/** Keep each subscription until the client releases it, including overlapping ones. */
export const createLiveSessionStreams = () => {
  const active = new Set<LiveStream>();
  const observe: HostConnection["observeAgentSessionLive"] = async (
    { runnerId, workspaceId },
    emit,
  ) => {
    const stream = { runnerId, workspaceId, emit };
    active.add(stream);
    return () => {
      active.delete(stream);
    };
  };
  const current = ({ runnerId, workspaceId }: RunnerWorkspaceRef) =>
    [...active].find((item) => item.runnerId === runnerId && item.workspaceId === workspaceId);
  return { active, observe, current };
};
