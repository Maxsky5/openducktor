import { Effect } from "effect";
import type { createAgentSessionCommandService } from "../agent-session-command-service";

const unexpected = (call: string) => () => Effect.die(new Error(`unexpected ${call}`));

/** The task dependencies of the session commands, for tests without a task session. */
export const unexpectedTaskDependencies = {
  taskReader: { getTask: unexpected("task read") },
  tasks: {
    agentSessionsList: unexpected("task session read"),
    agentSessionUpsert: unexpected("task session write"),
    agentSessionUpdateModel: unexpected("task model write"),
    applyStartEvent: unexpected("task transition"),
  },
  taskLifecycle: { acquireLifecycle: unexpected("task lifecycle") },
  taskSessionStart: {
    prepare: unexpected("task start"),
    complete: unexpected("task completion"),
  },
  persistTaskModel: unexpected("task model write"),
} satisfies Partial<Parameters<typeof createAgentSessionCommandService>[0]>;
