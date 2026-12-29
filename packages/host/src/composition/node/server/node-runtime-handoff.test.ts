import { expect, test } from "bun:test";
import { BUILTIN_WORKFLOW_DESIGNER_ROLE_ID } from "@openducktor/contracts";
import { repositoryScopeForSession } from "../../../domain/workspace-sessions/workspace-session-role";
import { stagedHandoffOwners } from "./node-runtime-handoff";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";

const target = (externalSessionId: string, roleSnapshotId: string | null = null) => ({
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  workingDirectory: "/repo",
  runtimeKind: "claude" as const,
  externalSessionId,
  sessionScope: repositoryScopeForSession("repo", roleSnapshotId),
});

test("a staged chat handoff owner keeps the built-in role of its chat", () => {
  const chat = (sessionId: string) => ({
    kind: "workspace_session" as const,
    workspaceId: "repo",
    sessionId,
  });
  const stagedOwners = () => [
    {
      chat: chat("designer"),
      target: target("staged-designer", BUILTIN_WORKFLOW_DESIGNER_ROLE_ID),
    },
    { chat: chat("remote"), target: { ...target("staged-custom"), runnerId: "other" } },
    { chat: chat("custom"), target: target("staged-custom", "role-1") },
    { chat: { ...chat("other"), workspaceId: "other" }, target: target("staged-other") },
  ];
  const owners = stagedHandoffOwners(
    { agentSessionCommandService: { handoff: { stagedOwners } } },
    "repo",
    TEST_RUNNER_ID,
  );
  expect(owners).toEqual([
    {
      runtimeKind: "claude",
      runtimeProfileId: "claude",
      externalSessionId: "staged-designer",
      kind: "workspace",
      sessionId: "designer",
      archived: false,
      roleSnapshotId: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
    },
    {
      runtimeKind: "claude",
      runtimeProfileId: "claude",
      externalSessionId: "staged-custom",
      kind: "workspace",
      sessionId: "custom",
      archived: false,
      roleSnapshotId: null,
    },
  ]);
});
