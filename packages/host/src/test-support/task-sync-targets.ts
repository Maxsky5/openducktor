import { Effect } from "effect";
import { TEST_RUNNER_ID } from "./runner-id";
import type { TaskSyncTargets } from "../application/tasks/sync/task-sync-targets";

export const testSyncTargets: TaskSyncTargets = () =>
  Effect.succeed(new Map([[TEST_RUNNER_ID, (work) => work]]));
