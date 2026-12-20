import { expect, test } from "bun:test";
import type { AgentToolPart } from "@openducktor/contracts";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { synchronizeConnectionState } from "../recovery/state-recovery";
import { waitForExpectation } from "../test-support/wait-for-expectation";
import {
  resolveToolPartSession,
  sessionToolPartQueryOptions,
  type ToolPartSession,
} from "./agent-session-tool-part";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";

test("resolveToolPartSession strips active runtimeProfileId when an earlier handoff sourceSession uses the default profile", () => {
  const active: ToolPartSession = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "workspace-1",
    runtimeKind: "codex",
    runtimeProfileId: "codex-work",
    workingDirectory: "/repo",
    externalSessionId: "active-session",
    sessionScope: { kind: "repository", workspaceId: "workspace-1" },
  };

  expect(resolveToolPartSession(active, undefined)).toBe(active);

  const defaultProfileEarlier = resolveToolPartSession(active, {
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "codex",
    workingDirectory: "/repo",
    externalSessionId: "earlier-default",
  });
  expect(defaultProfileEarlier.externalSessionId).toBe("earlier-default");
  expect("runtimeProfileId" in defaultProfileEarlier).toBe(false);

  const namedProfileEarlier = resolveToolPartSession(active, {
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "codex",
    runtimeProfileId: "codex-personal",
    workingDirectory: "/repo",
    externalSessionId: "earlier-personal",
  });
  expect(namedProfileEarlier.externalSessionId).toBe("earlier-personal");
  expect(namedProfileEarlier.runtimeProfileId).toBe("codex-personal");
});

test("a reconnect does not read a finished tool part again", async () => {
  const queryClient = new QueryClient();
  const part: AgentToolPart = {
    kind: "tool",
    messageId: "message",
    partId: "part",
    callId: "call",
    tool: "bash",
    toolType: "bash",
    status: "completed",
    output: "full output",
  };
  let reads = 0;
  const options = sessionToolPartQueryOptions(
    {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
      externalSessionId: "session",
      sessionScope: { kind: "repository", workspaceId: "workspace-1" },
    },
    part,
    async () => {
      reads += 1;
      return part;
    },
    queryClient,
  );
  const stop = new QueryObserver(queryClient, options).subscribe(() => {});
  try {
    await waitForExpectation(() => expect(queryClient.getQueryData(options.queryKey)).toBe(part));

    await synchronizeConnectionState(queryClient, [], true, {
      hostChanged: false,
      missedEventNames: [],
    });

    expect(reads).toBe(1);
    expect(queryClient.getQueryState(options.queryKey)?.isInvalidated).toBe(false);
  } finally {
    stop();
    queryClient.clear();
  }
});
