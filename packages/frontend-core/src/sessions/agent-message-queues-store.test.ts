import { describe, expect, test } from "bun:test";
import { createAgentMessageQueueSnapshot } from "../test-support/agent-message-send-fixture";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { createAgentMessageQueuesStore } from "./agent-message-queues-store";

const scope = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace-1" };
const ref = {
  ...scope,
  runtimeKind: "codex" as const,
  workingDirectory: "/repo",
  externalSessionId: "session-1",
};
const target = {
  ...ref,
  sessionScope: { kind: "repository" as const, workspaceId: "workspace-1" },
};

describe("createAgentMessageQueuesStore", () => {
  test("keeps the newest revision of each queue", () => {
    const store = createAgentMessageQueuesStore();
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });

    store.apply(
      createAgentMessageQueueSnapshot({ target, revision: 2, texts: ["first", "second"] }),
    );
    store.apply(createAgentMessageQueueSnapshot({ target, revision: 1, texts: ["first"] }));

    expect(store.getQueue(ref)?.entries).toHaveLength(2);
    expect(notifications).toBe(1);
  });

  test("hides an empty queue but keeps its revision against late updates", () => {
    const store = createAgentMessageQueuesStore();

    store.apply(createAgentMessageQueueSnapshot({ target, revision: 3 }));
    store.apply(createAgentMessageQueueSnapshot({ target, revision: 2, texts: ["first"] }));

    expect(store.getQueue(ref)).toBeNull();
  });

  test("shows a paused queue without messages", () => {
    const store = createAgentMessageQueuesStore();

    store.apply(createAgentMessageQueueSnapshot({ target, pause: { message: "Stopped." } }));

    expect(store.getQueue(ref)?.pause).toEqual({ message: "Stopped." });
  });

  test("replaces only the queues of the snapshot workspace", () => {
    const store = createAgentMessageQueuesStore();
    const otherRef = { ...ref, workspaceId: "workspace-2", workingDirectory: "/other" };
    store.apply(createAgentMessageQueueSnapshot({ target, revision: 5, texts: ["stale"] }));
    store.apply(
      createAgentMessageQueueSnapshot({
        target: { ...otherRef, sessionScope: { kind: "repository", workspaceId: "workspace-2" } },
        revision: 6,
        texts: ["other"],
      }),
    );

    store.replaceWorkspace(scope, [createAgentMessageQueueSnapshot({ target, texts: ["fresh"] })]);

    expect(store.getQueue(ref)?.entries.map((entry) => entry.submissionId)).toEqual([
      "submission-fresh",
    ]);
    expect(store.getQueue(otherRef)).not.toBeNull();
    store.replaceWorkspace(scope, []);
    expect(store.getQueue(ref)).toBeNull();
  });

  test("removes an accepted message but still applies the host update that removes it", () => {
    const store = createAgentMessageQueuesStore();
    store.apply(createAgentMessageQueueSnapshot({ target, texts: ["first", "second"] }));

    store.removeAccepted(ref, "submission-first");
    expect(store.getQueue(ref)?.entries.map((entry) => entry.submissionId)).toEqual([
      "submission-second",
    ]);

    store.apply(
      createAgentMessageQueueSnapshot({ target, revision: 2, texts: ["second", "third"] }),
    );
    expect(store.getQueue(ref)?.entries.map((entry) => entry.submissionId)).toEqual([
      "submission-second",
      "submission-third",
    ]);
  });
});

describe("a sent message in the queue", () => {
  const message = {
    submissionId: "submission-new",
    parts: [{ kind: "text" as const, text: "new" }],
  };
  const submissions = (store: ReturnType<typeof createAgentMessageQueuesStore>) =>
    store.getQueue(ref)?.entries.map((entry) => entry.submissionId);

  test("shows after the reported messages until the host reports it", () => {
    const store = createAgentMessageQueuesStore();
    store.apply(createAgentMessageQueueSnapshot({ target, revision: 1, texts: ["first"] }));
    store.showSent(target, message);
    expect(submissions(store)).toEqual(["submission-first", "submission-new"]);
    // A stable queue lets the composer keep its rows between unrelated updates.
    expect(store.getQueue(ref)).toBe(store.getQueue(ref));

    store.apply(createAgentMessageQueueSnapshot({ target, revision: 2, texts: ["first", "new"] }));
    expect(submissions(store)).toEqual(["submission-first", "submission-new"]);
    store.apply(createAgentMessageQueueSnapshot({ target, revision: 3 }));
    expect(store.getQueue(ref)).toBeNull();
  });

  test("lets an action wait until the host answers the send", async () => {
    const store = createAgentMessageQueuesStore();
    await store.whenSettled("submission-new");
    store.showSent(target, message);
    let isSettled = false;
    const settled = store.whenSettled("submission-new").then(() => {
      isSettled = true;
    });
    await Promise.resolve();
    expect(isSettled).toBe(false);

    store.settleSent("submission-new");
    await settled;
    expect(store.getQueue(ref)).toBeNull();
  });
});
