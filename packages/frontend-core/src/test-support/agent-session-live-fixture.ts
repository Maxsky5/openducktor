import { TEST_RUNNER_ID } from "./runner-fixture";
import type { AgentSessionLiveSnapshotEnvelope } from "@openducktor/contracts";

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
