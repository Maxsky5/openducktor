import { describe, expect, test } from "bun:test";
import {
  currentAgentSessionReadModelLoadState,
  readyAgentSessionReadModelLoadState,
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
