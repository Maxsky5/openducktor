import { afterEach, describe, expect, test } from "bun:test";
import { createQueueReleaseHarness } from "./test-support/queue-release-harness";

const INTERRUPTED = "The last turn stopped before it finished.";
const USAGE_LIMIT =
  "The agent reached a usage limit: Usage limit reached. The next message waits until the session resumes.";
const goal = { objective: "Fix the tests" };

type Harness = Awaited<ReturnType<typeof createQueueReleaseHarness>>;
const harnesses: Harness[] = [];
const open = async () => {
  const h = await createQueueReleaseHarness();
  harnesses.push(h);
  return h;
};
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.cleanup();
});

/** Each kind of turn that runs while a message waits, from its start to the queued message. */
const RUNNING_TURNS: [string, (h: Harness) => Promise<void>][] = [
  ["a prompt", (h) => h.prompt("first")],
  [
    "a manual compaction",
    async (h) => {
      await h.prompt("first");
      await h.end();
      await h.compact();
    },
  ],
  [
    "a resumed turn that was interrupted",
    async (h) => {
      await h.prompt("first");
      await h.end("interrupted");
      await h.continueTurn();
    },
  ],
  [
    "a prompt with an answered question",
    async (h) => {
      await h.prompt("first");
      await h.askAndAnswer();
    },
  ],
  ["a turn that no user message started", (h) => h.continueTurn()],
];

const expectDeliveredOnce = async (h: Harness) => {
  expect(h.sent()).toEqual(["next:new_turn"]);
  expect(h.waiting()).toEqual([]);
  expect(h.pause()).toBeNull();
  // The turn of the delivered message ends too. Nothing goes out again.
  await h.prompt("next");
  await h.end();
  expect(h.sent()).toEqual(["next:new_turn"]);
};

describe("a turn that ends on the current link", () => {
  test.each(RUNNING_TURNS)("%s releases the next message", async (_, start) => {
    const h = await open();
    await start(h);
    expect(await h.queue("next")).toBe("queued");

    await h.end();

    await expectDeliveredOnce(h);
    expect(h.historyReads()).toBe(0);
  });

  test("a goal as the first input releases the next message when it is complete", async () => {
    const h = await open();
    await h.submitGoal(goal.objective);
    await h.workOnGoal({ ...goal, status: "active" });
    expect((await h.submit("next")).kind).toBe("queued");
    await h.end("completed", { activity: "running", goal: { ...goal, status: "active" } });
    expect(h.sent()).toEqual([]);

    await h.end("completed", { goal: { ...goal, status: "complete" } });

    await expectDeliveredOnce(h);
    expect(h.historyReads()).toBe(0);
  });

  test("a turn that resumes after a usage limit releases the next message", async () => {
    const h = await open();
    await h.prompt("first");
    await h.queue("next");
    await h.usageLimit();
    await h.end("failed");
    expect(h.pause()).toBe(USAGE_LIMIT);

    await h.continueTurn();
    expect(h.sent()).toEqual([]);
    await h.end();

    await expectDeliveredOnce(h);
    expect(h.historyReads()).toBe(0);
  });

  test.each([
    ["a stop", "interrupted", "You stopped the agent."],
    ["an interruption", "interrupted", INTERRUPTED],
    ["a failure", "failed", "The last turn failed."],
  ] as const)("%s pauses the queue until the user resumes it", async (cause, outcome, pause) => {
    const h = await open();
    await h.prompt("first");
    await h.queue("next");
    if (cause === "a stop") await h.stop();

    await h.end(outcome);
    expect(h.pause()).toBe(pause);
    expect(h.sent()).toEqual([]);

    await h.resumeQueue();
    await expectDeliveredOnce(h);
  });
});

describe("a turn that ends while the server cannot see it", () => {
  test.each(RUNNING_TURNS)("%s releases the next message after a reconnect", async (_, start) => {
    const h = await open();
    await start(h);
    await h.queue("next");
    h.loseLink();

    await h.end();
    expect(h.sent()).toEqual([]);
    await h.reconnect();

    await expectDeliveredOnce(h);
    expect(h.historyReads()).toBe(0);
  });

  test.each(RUNNING_TURNS)(
    "%s releases the next message after a server crash",
    async (_, start) => {
      const h = await open();
      await start(h);
      await h.queue("next");
      await h.crashServer();

      await h.end();
      await h.reconnect();

      await expectDeliveredOnce(h);
      expect(h.historyReads()).toBe(0);
    },
  );

  test("a turn that still runs after a server crash releases the next message at its end", async () => {
    const h = await open();
    await h.prompt("first");
    await h.end();
    await h.compact();
    await h.queue("next");
    await h.crashServer();
    await h.reconnect();
    expect(h.sent()).toEqual([]);
    expect(h.pause()).toBeNull();

    await h.end();

    await expectDeliveredOnce(h);
  });

  test("a turn that resumes after a usage limit releases the next message after a reconnect", async () => {
    const h = await open();
    await h.prompt("first");
    await h.queue("next");
    await h.usageLimit();
    await h.end("failed");
    h.loseLink();
    await h.continueTurn();
    await h.end();

    await h.reconnect();

    await expectDeliveredOnce(h);
    expect(await h.savedPause()).toBeNull();
  });

  test("a failed turn pauses the queue after a reconnect", async () => {
    const h = await open();
    await h.prompt("first");
    await h.queue("next");
    h.loseLink();
    await h.end("failed");

    await h.reconnect();

    expect(h.pause()).toBe("The last turn failed.");
    expect(h.sent()).toEqual([]);
    await h.resumeQueue();
    await expectDeliveredOnce(h);
  });
});

describe("a server that stopped between the end of a turn and the next message", () => {
  const stopAfterCommit = async (h: Harness) => {
    await h.queue("next");
    h.loseLink();
    await h.end();
    await h.commitFacts();
    await h.crashServer();
  };

  test("the saved turn and the native history release the next message", async () => {
    const h = await open();
    await h.prompt("first");
    await stopAfterCommit(h);

    await h.reconnect();

    await expectDeliveredOnce(h);
    expect(h.historyReads()).toBe(1);
  });

  test("a turn without a saved proof pauses the queue", async () => {
    const h = await open();
    await h.prompt("first");
    await h.end();
    await h.compact();
    await stopAfterCommit(h);

    await h.reconnect();

    expect(h.sent()).toEqual([]);
    expect(h.pause()).toBe(INTERRUPTED);
    await h.resumeQueue();
    await expectDeliveredOnce(h);
  });

  test("a failed history read pauses the queue with its cause", async () => {
    const h = await open();
    await h.prompt("first");
    await stopAfterCommit(h);
    h.failHistory("Cannot read the session history.");

    await h.reconnect();

    expect(h.sent()).toEqual([]);
    expect(h.pause()).toBe("Cannot read the session history.");
    await h.resumeQueue();
    await expectDeliveredOnce(h);
  });
});

test("a message that the runtime took before a link loss leaves no hold on the next queue", async () => {
  const h = await open();
  expect(await h.submitOverLostLink("first")).toBe("queued");
  await h.prompt("first");
  await h.reconnect();
  expect(h.waiting()).toEqual([]);

  await h.queue("next");
  await h.end();

  await expectDeliveredOnce(h);
});

describe("a turn that a crash cut", () => {
  test.each(["the runner", "the app"])(
    "pauses the queue with a reason after %s stopped",
    async (process) => {
      const h = await open();
      await h.prompt("first");
      await h.queue("next");
      h.crashRunner();
      if (process === "the app") await h.crashServer();
      await h.reconnect();
      // The runtime has no session until the user opens the chat.
      expect(h.sent()).toEqual([]);

      await h.openChat();
      expect(h.pause()).toBe(INTERRUPTED);
      expect(await h.savedPause()).toEqual({ cause: "turn_interrupted" });
      // A new message joins the queue, which still shows why it waits.
      expect((await h.submit("later")).kind).toBe("queued");
      expect(h.pause()).toBe(INTERRUPTED);
      expect(h.sent()).toEqual([]);

      await h.resumeQueue();
      expect(h.sent()).toEqual(["next:new_turn"]);
      await h.prompt("next");
      await h.end();
      expect(h.sent()).toEqual(["next:new_turn", "later:new_turn"]);
      expect(h.waiting()).toEqual([]);
    },
  );
});
