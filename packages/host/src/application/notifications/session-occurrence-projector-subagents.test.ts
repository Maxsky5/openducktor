import { expect, test } from "bun:test";
import type {
  AgentSessionLiveRef,
  AgentSessionLiveSnapshot,
  AgentSessionScope,
} from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import type { SubagentWork } from "../subagents/subagent-work";
import { createSessionOccurrenceProjector } from "./session-occurrence-projector";

const refOf = (externalSessionId: string): AgentSessionLiveRef => ({
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "codex",
  workingDirectory: "/repo",
  externalSessionId,
});
const parent = refOf("parent");
const subagent = refOf("subagent");
const chat: AgentSessionScope = { kind: "repository", workspaceId: "repo" };
const task: AgentSessionScope = {
  kind: "workflow",
  workspaceId: "repo",
  taskId: "task",
  role: "build",
};

const harness = (owner: AgentSessionScope | null = chat) => {
  const state = { owner };
  const projector = createSessionOccurrenceProjector({ resolveAssociation: () => state.owner });
  let episode = 0;
  const kinds = (occurrences: ReturnType<typeof projector.accept>) =>
    occurrences.map(({ kind }) => kind);
  const upsert = (ref: AgentSessionLiveRef, overrides: Partial<AgentSessionLiveSnapshot> = {}) =>
    kinds(
      projector.accept({
        type: "session_upsert",
        session: {
          ref,
          activity: "running",
          executionEpisodeId: `episode-${episode}`,
          title: "Session",
          startedAt: "2026-09-01T00:00:00Z",
          contextUsage: null,
          pendingApprovals: [],
          pendingQuestions: [],
          ...overrides,
        },
      }),
    );
  const emit = (
    ref: AgentSessionLiveRef,
    event:
      | { type: "session_idle"; turnOutcome: "completed" }
      | { type: "session_error"; message: string },
  ) =>
    kinds(
      projector.accept({
        type: "transcript_event",
        event: {
          ...event,
          sessionRef: ref,
          externalSessionId: ref.externalSessionId,
          timestamp: "2026-09-01T00:01:00Z",
        },
      }),
    );
  return {
    state,
    projector,
    upsert,
    turn: (ref: AgentSessionLiveRef) => {
      episode += 1;
      return upsert(ref);
    },
    idle: (ref: AgentSessionLiveRef) =>
      emit(ref, { type: "session_idle", turnOutcome: "completed" }),
    fail: (ref: AgentSessionLiveRef) => emit(ref, { type: "session_error", message: "It failed." }),
    work: (state: SubagentWork["state"], delivery?: SubagentWork["delivery"]) =>
      kinds(projector.acceptSubagentWork({ parent, subagent, state, delivery })),
  };
};

test.each([chat, task])("a subagent of a %o ends or fails without a notification", (owner) => {
  const h = harness(owner);
  h.work("working");
  h.turn(subagent);
  expect(h.idle(subagent)).toEqual([]);
  h.turn(subagent);
  expect(h.fail(subagent)).toEqual([]);
  expect(
    h.upsert(subagent, {
      launchFailure: {
        messageId: "launch",
        message: "No model.",
        timestamp: "2026-09-01T00:00:00Z",
      },
    }),
  ).toEqual([]);
});

test("a subagent still notifies a permission that only the user can give", () => {
  const h = harness(task);
  h.work("working");
  h.turn(subagent);
  expect(
    h.upsert(subagent, {
      pendingApprovals: [
        { requestId: "approval", requestType: "command_execution", title: "Run the tests" },
      ],
    }),
  ).toEqual(["agent.permission_requested"]);
});

test("a subagent that gets its owner after it ended stays silent", () => {
  const h = harness(null);
  h.turn(subagent);
  h.fail(subagent);
  h.work("working");
  h.state.owner = task;
  expect(h.projector.reconcileAssociations()).toEqual([]);
});

test("a parent notifies once, after the turn that reads the last result", () => {
  const h = harness();
  h.turn(parent);
  h.work("working");
  expect(h.idle(parent)).toEqual([]);
  h.turn(parent);
  h.work("working");
  expect(h.idle(parent)).toEqual([]);
  h.turn(parent);
  expect(h.work("settled")).toEqual([]);
  expect(h.idle(parent)).toEqual(["agent.session_idle"]);
  expect(h.work("settled")).toEqual([]);
});

test("a parent notifies when no result can start its next turn", () => {
  const h = harness();
  h.turn(parent);
  h.work("working");
  h.idle(parent);
  expect(h.work("settled")).toEqual(["agent.session_idle"]);
  expect(h.work("settled")).toEqual([]);
});

test("a result receipt before the start of its turn sends no early notification", () => {
  const h = harness();
  h.turn(parent);
  h.work("working");
  h.idle(parent);
  h.work("working", "sending");
  expect(h.work("settled", "delivered")).toEqual([]);
  h.turn(parent);
  expect(h.idle(parent)).toEqual(["agent.session_idle"]);
});

test("a result receipt after the end of its turn sends the held notification", () => {
  const h = harness();
  h.turn(parent);
  h.work("working");
  h.idle(parent);
  h.work("working", "sending");
  h.turn(parent);
  expect(h.idle(parent)).toEqual([]);
  expect(h.work("settled", "delivered")).toEqual(["agent.session_idle"]);
});

test("a result that fails after its send shows the held notification", () => {
  const h = harness();
  h.turn(parent);
  h.work("working");
  h.idle(parent);
  h.work("working", "sending");
  expect(h.work("settled", "failed")).toEqual(["agent.session_idle"]);
});

test("a stopped parent stays silent when its subagents end", () => {
  const h = harness();
  h.turn(parent);
  h.work("working");
  h.idle(parent);
  expect(h.work("stopped")).toEqual([]);
  expect(h.work("settled")).toEqual([]);
});

test("a parent error notifies while its subagents work", () => {
  const h = harness();
  h.turn(parent);
  h.work("working");
  h.idle(parent);
  expect(h.fail(parent)).toEqual(["agent.session_error"]);
  expect(h.work("settled")).toEqual([]);
});
