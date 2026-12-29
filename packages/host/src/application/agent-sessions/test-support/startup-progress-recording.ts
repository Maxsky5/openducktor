import type { StartupOperationSnapshot } from "@openducktor/contracts";
import { Effect } from "effect";
import { createStartupProgressRecorder } from "../session-startup-progress";

/** Records the snapshots of a workspace startup that the test does not finalize. */
export const recordStartupProgress = () => {
  const snapshots: StartupOperationSnapshot[] = [];
  const progress = createStartupProgressRecorder(
    {
      context: { startupAttemptId: "attempt", operationId: "operation" },
      hostInstanceId: "host",
      workspaceId: "workspace",
      scope: { kind: "workspace" },
    },
    (snapshot) => snapshots.push(snapshot),
    () => Effect.die(new Error("The test does not finalize a startup.")),
    () => Effect.void,
  );
  return { progress, snapshots };
};
