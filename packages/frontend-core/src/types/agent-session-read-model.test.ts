import { describe, expect, test } from "bun:test";
import {
  type AgentSessionReadModelLoadState,
  currentAgentSessionReadModelLoadState,
  failedAgentSessionReadModelLoadState,
  loadingAgentSessionReadModelLoadState,
  readyAgentSessionReadModelLoadState,
  sessionReadModelForRunner,
  sessionReadModelLoadStates,
  unavailableAgentSessionReadModelLoadState,
} from "./agent-session-read-model";

describe("currentAgentSessionReadModelLoadState", () => {
  test("keeps an established workspace read model during task refreshes", () => {
    expect(
      currentAgentSessionReadModelLoadState({
        workspaceId: "workspace-1",
        state: readyAgentSessionReadModelLoadState("workspace-1"),
      }),
    ).toEqual(readyAgentSessionReadModelLoadState("workspace-1"));
  });

  test("loads when task data is pending before a workspace read model exists", () => {
    expect(
      currentAgentSessionReadModelLoadState({
        workspaceId: "workspace-1",
        state: unavailableAgentSessionReadModelLoadState,
      }),
    ).toEqual({
      kind: "loading",
      workspaceId: "workspace-1",
    });
  });
});

describe("sessionReadModelForRunner", () => {
  const ready = readyAgentSessionReadModelLoadState("workspace-1");
  const loading = loadingAgentSessionReadModelLoadState("workspace-1");
  const failed = failedAgentSessionReadModelLoadState("workspace-1", "Read failed", "task-records");

  test.each<[AgentSessionReadModelLoadState, AgentSessionReadModelLoadState]>([
    [loading, loading],
    [failed, failed],
    [ready, unavailableAgentSessionReadModelLoadState],
  ])("an offline runner has the state of its saved records: %j", (records, expected) => {
    for (const streams of [new Map(), new Map([["online", ready]])]) {
      const states = sessionReadModelLoadStates(records, streams);
      expect(sessionReadModelForRunner(states, "offline")).toEqual(expected);
    }
  });
});
