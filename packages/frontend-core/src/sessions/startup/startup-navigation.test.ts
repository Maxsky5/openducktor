import { expect, test } from "bun:test";
import { GOAL_SLASH_COMMAND } from "@openducktor/contracts";
import { pendingFirstMessageOf } from "./first-message-outcome";
import type { StartupAttempt, StartupAttemptStatus } from "./startup-attempt-store";
import {
  canOpenStartupSession,
  canOpenWorkspaceStartupRecovery,
  findWorkspaceSessionStartupAttempt,
} from "./startup-navigation";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";

const savedAttempt = (phase: StartupAttemptStatus["phase"]): StartupAttempt => ({
  id: "attempt",
  origin: { workspaceId: "workspace", runnerId: TEST_RUNNER_ID, scope: { kind: "workspace" } },
  label: "Start workspace session",
  presentation: "dialog",
  status: { phase },
  instructionRequired: false,
  operations: [],
  ownership: {
    state: "saved",
    target: {
      kind: "workspace",
      record: {
        id: "saved",
        runnerId: TEST_RUNNER_ID,
        runtimeKind: "codex",
        externalSessionId: "native",
        executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
        selectedModel: null,
        roleSnapshot: null,
        generatedTitle: null,
        manualTitle: null,
        targetBranch: null,
        createdAt: 1,
        updatedAt: 1,
        archivedAt: null,
      },
    },
  },
  navigationTarget: { kind: "workspace_session", workspaceId: "workspace", sessionId: "saved" },
});

test.each([
  ["submitting", false],
  ["waiting", false],
  ["running", false],
  ["settling", false],
  ["ready", true],
  ["failed", true],
  ["canceled", true],
] as const)("saved %s startup exposes Open only after settlement", (phase, expected) => {
  expect(canOpenStartupSession(savedAttempt(phase))).toBe(expected);
});

test("Open needs saved native ownership and its navigation target", () => {
  const attempt = savedAttempt("failed");
  if (attempt.ownership.state !== "saved" || attempt.ownership.target.kind !== "workspace")
    throw new Error("Missing saved workspace fixture.");
  attempt.ownership.target.record.externalSessionId = null;
  expect(canOpenStartupSession(attempt)).toBe(false);
  expect(
    canOpenStartupSession({ ...savedAttempt("failed"), ownership: { state: "unknown" } }),
  ).toBe(false);
  const { navigationTarget: _target, ...withoutTarget } = savedAttempt("failed");
  expect(canOpenStartupSession(withoutTarget)).toBe(false);
  expect(canOpenStartupSession(null)).toBe(false);
});

test("canOpenWorkspaceStartupRecovery allows reopening saved-unbound and pending workspace attempts", () => {
  const unboundFailed = savedAttempt("failed");
  if (
    unboundFailed.ownership.state !== "saved" ||
    unboundFailed.ownership.target.kind !== "workspace"
  ) {
    throw new Error("Missing saved workspace fixture.");
  }
  unboundFailed.ownership.target.record.externalSessionId = null;
  expect(canOpenWorkspaceStartupRecovery(unboundFailed)).toBe(true);

  const unboundRunning = savedAttempt("running");
  if (
    unboundRunning.ownership.state === "saved" &&
    unboundRunning.ownership.target.kind === "workspace"
  ) {
    unboundRunning.ownership.target.record.externalSessionId = null;
  }
  expect(canOpenWorkspaceStartupRecovery(unboundRunning)).toBe(true);

  expect(
    canOpenWorkspaceStartupRecovery({
      ...savedAttempt("failed"),
      ownership: { state: "not_saved" },
    }),
  ).toBe(false);
  expect(canOpenWorkspaceStartupRecovery(null)).toBe(false);
});

test("findWorkspaceSessionStartupAttempt returns the newest attempt matching workspace and session id", () => {
  const older = { ...savedAttempt("failed"), id: "attempt-old" };
  const newer = { ...savedAttempt("running"), id: "attempt-new" };
  const otherWorkspace: StartupAttempt = {
    ...savedAttempt("failed"),
    id: "attempt-other-ws",
    origin: { workspaceId: "other-ws", runnerId: TEST_RUNNER_ID, scope: { kind: "workspace" } },
  };
  expect(
    findWorkspaceSessionStartupAttempt([older, otherWorkspace, newer], "workspace", "saved")?.id,
  ).toBe("attempt-new");
  expect(
    findWorkspaceSessionStartupAttempt([older, otherWorkspace], "workspace", "missing"),
  ).toBeNull();
});

test("stops showing the first message once the runtime accepted a /goal", () => {
  const composer = (text: string) => ({ segments: [{ id: "t1", kind: "text" as const, text }] });
  const attempt = (
    text: string,
    state: "submitting" | "accepted" | "not_sent",
  ): StartupAttempt => ({
    ...savedAttempt("ready"),
    submittedComposer: composer(text),
    instruction: { state },
  });

  expect(pendingFirstMessageOf(attempt("/goal Ship it", "submitting"))).toEqual(
    composer("/goal Ship it"),
  );
  expect(pendingFirstMessageOf(attempt("/goal Ship it", "accepted"))).toBeNull();
  // The menu splits the text around the command, so a picked `/goal` follows an empty text.
  const picked: StartupAttempt = {
    ...attempt("", "accepted"),
    submittedComposer: {
      segments: [
        { id: "t0", kind: "text", text: "" },
        { id: "g1", kind: "slash_command", command: { ...GOAL_SLASH_COMMAND, hints: [] } },
        { id: "t1", kind: "text", text: " Ship it" },
      ],
    },
  };
  expect(pendingFirstMessageOf(picked)).toBeNull();
  // A message stays until the runtime reports it in the transcript.
  expect(pendingFirstMessageOf(attempt("Ship it", "accepted"))).toEqual(composer("Ship it"));
  // The composer has the text of a refused message again.
  const refused = attempt("Ship it", "not_sent");
  expect(
    pendingFirstMessageOf({ ...refused, status: { ...refused.status, phase: "failed" } }),
  ).toBeNull();
});
