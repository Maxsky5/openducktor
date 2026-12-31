import { describe, expect, test } from "bun:test";
import type { AgentSessionRecord } from "@openducktor/contracts";
import { sessionMessagesToArray } from "../../../test-support/session-message-test-helpers";
import type { AgentSessionState } from "../../../types/agent-orchestrator";
import {
  fromPersistedSessionRecord,
  toPersistedSessionIdentity,
  toPersistedSelectedModel,
  toPersistedSessionView,
} from "./persistence";
import { createAgentSessionCollection, replaceAgentSession } from "../../agent-session-collection";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";
import { agentSessionRecordFixture } from "../../../test-support/agent-session-record-fixture";

const recordFixture = agentSessionRecordFixture("external-1", {
  startedAt: "2026-02-22T08:00:00.000Z",
  selectedModel: {
    runtimeKind: "opencode",
    providerId: "openai",
    modelId: "gpt-5",
    variant: "low",
    profileId: "xhigh",
  },
});

const loadRecordFixture = (record: AgentSessionRecord = recordFixture): AgentSessionState =>
  fromPersistedSessionRecord({ workspaceId: "workspace-1", taskId: "task-1", record });

describe("agent-orchestrator/support/persistence", () => {
  test("loads persisted sessions as idle until runtime state is read", () => {
    const loadedSession = loadRecordFixture();
    expect(loadedSession.status).toBe("idle");
    expect(loadedSession.title).toBe("BUILD task-1");
    expect(loadedSession.runtimeKind).toBe("opencode");
    expect(loadedSession.pendingApprovals).toEqual([]);
    expect(loadedSession.pendingQuestions).toEqual([]);
    expect(sessionMessagesToArray(loadedSession)).toEqual([]);
    expect(loadedSession.selectedModel).toEqual(recordFixture.selectedModel);
  });

  test("a saved record that changes nothing keeps the session of the store", () => {
    const view = (record: AgentSessionRecord, current?: AgentSessionState) =>
      toPersistedSessionView({ workspaceId: "workspace-1", taskId: "task-1", record, current });
    const current = view(recordFixture, view(recordFixture));
    const collection = createAgentSessionCollection([current]);
    // Each read gives new objects with the same values.
    const again = view(structuredClone({ ...recordFixture, lastActivityAt: 5 }), current);
    expect(replaceAgentSession(collection, again)).toBe(collection);
  });

  test("keeps the selected speed through load and persistence", () => {
    const record: AgentSessionRecord = {
      ...recordFixture,
      runtimeKind: "claude",
      selectedModel: {
        runtimeKind: "claude",
        providerId: "claude",
        modelId: "opus",
        speed: "fast",
      },
    };

    expect(toPersistedSelectedModel(loadRecordFixture(record))).toEqual(record.selectedModel);
  });

  test("derives persisted session identity from mandatory durable runtime fields", () => {
    expect(
      toPersistedSessionIdentity({
        ...recordFixture,
        runtimeKind: "codex",
        workingDirectory: " /tmp/repo/worktree ",
        selectedModel: null,
      }),
    ).toEqual({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "external-1",
      runtimeKind: "codex",
      workingDirectory: "/tmp/repo/worktree",
    });
  });

  test("rejects persisted selected models without a runtime kind", () => {
    const invalidRecord: AgentSessionRecord = {
      ...recordFixture,
      // @ts-expect-error -- This case verifies runtime rejection of a selected model without runtimeKind.
      selectedModel: {
        providerId: "openai",
        modelId: "gpt-5",
      },
    };

    expect(() =>
      fromPersistedSessionRecord({
        workspaceId: "workspace-1",
        taskId: "task-1",
        record: invalidRecord,
      }),
    ).toThrow("Persisted session 'external-1' selected model is missing runtime kind.");
  });

  test("rejects persisted selected models whose runtime kind disagrees with the session", () => {
    const invalidRecord: AgentSessionRecord = {
      ...recordFixture,
      selectedModel: {
        runtimeKind: "codex",
        providerId: "openai",
        modelId: "gpt-5",
      },
    };

    expect(() =>
      fromPersistedSessionRecord({
        workspaceId: "workspace-1",
        taskId: "task-1",
        record: invalidRecord,
      }),
    ).toThrow(
      "Persisted session 'external-1' selected model runtime kind does not match session runtime kind.",
    );
  });

  test("rejects persisting selected models without a runtime kind", () => {
    const session: AgentSessionState = {
      ...loadRecordFixture(),
      selectedModel: {
        providerId: "openai",
        modelId: "gpt-5",
      },
    };

    expect(() => toPersistedSelectedModel(session)).toThrow(
      "Session 'external-1' selected model is missing runtime kind.",
    );
  });

  test("rejects persisting selected models whose runtime kind disagrees with the session", () => {
    const session: AgentSessionState = {
      ...loadRecordFixture(),
      selectedModel: {
        runtimeKind: "codex",
        providerId: "openai",
        modelId: "gpt-5",
      },
    };

    expect(() => toPersistedSelectedModel(session)).toThrow(
      "Session 'external-1' selected model runtime kind does not match session runtime kind.",
    );
  });
});
