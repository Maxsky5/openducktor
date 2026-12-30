import { expect, test } from "bun:test";
import type { StartupInstruction, WorkspaceSession } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { waitForFirstMessage } from "./first-message-outcome";

const record: WorkspaceSession = {
  id: "session-1",
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  externalSessionId: "native-1",
  executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
  selectedModel: null,
  roleSnapshot: null,
  generatedTitle: null,
  manualTitle: null,
  targetBranch: null,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
};

const startSession = () => {
  const { startupAttempts } = createTestClientConnection();
  const id = startupAttempts.begin({
    origin: {
      workspaceId: "ws-1",
      runnerId: TEST_RUNNER_ID,
      scope: { kind: "workspace", draftId: "session-1" },
    },
    label: "Ship it",
    presentation: "inline",
  });
  let outcome: boolean | null = null;
  void waitForFirstMessage(startupAttempts, id).then((sent) => {
    outcome = sent;
  });
  return {
    startupAttempts,
    id,
    save: () =>
      startupAttempts.setSaved(id, { state: "saved", target: { kind: "workspace", record } }),
    outcome: async () => {
      await Bun.sleep(0);
      return outcome;
    },
  };
};

test.each<StartupInstruction["state"]>(["accepted", "queued"])(
  "the message arrived when the runtime reports it as %s",
  async (state) => {
    const start = startSession();
    expect(await start.outcome()).toBeNull();
    start.save();
    expect(await start.outcome()).toBeNull();
    start.startupAttempts.setInstruction(start.id, { state });
    expect(await start.outcome()).toBe(true);
  },
);

test("a failure before the save waits for Retry, and a discard ends the wait", async () => {
  const start = startSession();
  start.startupAttempts.fail(start.id, "Git could not create the worktree.");
  expect(await start.outcome()).toBeNull();
  start.startupAttempts.release(start.id);
  expect(await start.outcome()).toBe(false);
});

test("a failure after the save did not send the message", async () => {
  const start = startSession();
  start.save();
  start.startupAttempts.fail(start.id, "The runtime stopped.");
  expect(await start.outcome()).toBe(false);
});

test("a recovery-blocked failure after the save keeps the first-message outcome unknown", async () => {
  const start = startSession();
  start.save();
  start.startupAttempts.fail(start.id, "Connection lost.", false);
  expect(await start.outcome()).toBeNull();
});
