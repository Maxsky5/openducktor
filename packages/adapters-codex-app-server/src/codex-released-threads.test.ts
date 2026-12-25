import { describe, expect, test } from "bun:test";
import {
  codexSessionRef,
  codexSessionRuntimeRef,
  createHarness,
  flushCodexAdapterWork,
  RecordingTransport,
} from "./codex-app-server-adapter.test-harness";
import type { CodexSubagentLinkState } from "./codex-subagent-link-state";

const ROOT = "thread-saved";
const CHILD = "child-thread";
const GRANDCHILD = "grandchild-thread";

const setup = (runtimeVersion: string | null = "codex-cli 0.179.0") => {
  const transport = new RecordingTransport("runtime-live", false);
  const failures: string[] = [];
  let loaded: string[] = [];
  const request = transport.request.bind(transport);
  let beforeUnsubscribe: () => Promise<void> = async () => {};
  let beforeResume: () => Promise<void> = async () => {};
  transport.request = async (input, onResponse?: () => void) => {
    if (input.method === "thread/loaded/list") {
      transport.calls.push(input);
      return { data: loaded, nextCursor: null };
    }
    const answer = request(input, onResponse);
    if (input.method === "thread/unsubscribe") await beforeUnsubscribe();
    if (input.method === "thread/resume") await beforeResume();
    return answer;
  };
  const { adapter } = createHarness({
    transportFactory: () => transport,
    readRuntimeVersion: () => runtimeVersion,
    onThreadUnloadFailure: ({ error }) => failures.push(error.message),
  });
  const internals: { subagents: CodexSubagentLinkState } = adapter;
  const threadCalls = (method: string) =>
    transport.calls.flatMap((call) =>
      call.method === method && "threadId" in call.params ? [call.params.threadId] : [],
    );
  return {
    adapter,
    transport,
    failures,
    link: (parentThreadId: string, childThreadId: string) =>
      internals.subagents.upsertLink({
        runtimeId: "runtime-live",
        parentThreadId,
        childThreadId,
        itemId: `spawn-${childThreadId}`,
        status: "completed",
      }),
    open: (threadId: string) => adapter.resumeSession(codexSessionRuntimeRef(threadId)),
    release: async (threadId: string) => {
      await adapter.releaseSession(codexSessionRef(threadId));
      await flushCodexAdapterWork();
    },
    unsubscribed: () => threadCalls("thread/unsubscribe"),
    resumed: () => threadCalls("thread/resume"),
    setLoaded: (threadIds: string[]) => {
      loaded = threadIds;
    },
    holdResume: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      beforeResume = () => promise;
      return resolve;
    },
    holdUnsubscribe: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      beforeUnsubscribe = () => promise;
      return resolve;
    },
  };
};

describe("Codex threads of released sessions", () => {
  test("ends the subscription to the complete session tree once", async () => {
    const codex = setup();
    await codex.open(ROOT);
    codex.link(ROOT, CHILD);
    codex.link(CHILD, GRANDCHILD);

    await codex.release(ROOT);
    await codex.release(ROOT);

    expect(codex.unsubscribed().toSorted()).toEqual([CHILD, GRANDCHILD, ROOT].toSorted());
    expect(codex.failures).toEqual([]);
  });

  test.each(["codex-cli 0.120.0", null])(
    "sends nothing when Codex %s can stop a running turn or is unknown",
    async (version) => {
      const codex = setup(version);
      await codex.open(ROOT);
      await codex.release(ROOT);
      expect(codex.unsubscribed()).toEqual([]);
    },
  );

  test("sends nothing for a session that is not open", async () => {
    const codex = setup();
    await codex.release(ROOT);
    expect(codex.transport.calls).toEqual([]);
  });

  test("keeps the subscription of a released subagent until its open parent is released", async () => {
    const codex = setup();
    await codex.open(ROOT);
    codex.link(ROOT, CHILD);
    await codex.open(CHILD);
    codex.link(CHILD, GRANDCHILD);

    await codex.release(CHILD);
    expect(codex.unsubscribed()).toEqual([]);

    await codex.release(ROOT);
    expect(codex.unsubscribed().toSorted()).toEqual([CHILD, GRANDCHILD, ROOT].toSorted());
  });

  test("keeps a subagent that is open as its own session", async () => {
    const codex = setup();
    await codex.open(ROOT);
    codex.link(ROOT, CHILD);
    await codex.open(CHILD);

    await codex.release(ROOT);
    expect(codex.unsubscribed()).toEqual([ROOT]);

    await codex.release(CHILD);
    expect(codex.unsubscribed()).toEqual([ROOT, CHILD]);
  });

  test("keeps a subagent that opens as its own session while its parent is released", async () => {
    const codex = setup();
    await codex.open(ROOT);
    codex.link(ROOT, CHILD);
    const answer = codex.holdResume();
    const opening = codex.open(CHILD);
    await flushCodexAdapterWork();
    expect(codex.resumed()).toEqual([ROOT, CHILD]);

    await codex.release(ROOT);
    expect(codex.unsubscribed()).toEqual([ROOT]);
    answer();
    await opening;
    await flushCodexAdapterWork();

    expect(codex.unsubscribed()).toEqual([ROOT]);
    expect(codex.failures).toEqual([]);
  });

  test("reopens a thread only after Codex answered the end of its subscription", async () => {
    const codex = setup();
    await codex.open(ROOT);
    const answer = codex.holdUnsubscribe();
    await codex.adapter.releaseSession(codexSessionRef(ROOT));

    const reopened = codex.open(ROOT);
    await flushCodexAdapterWork();
    expect(codex.resumed()).toEqual([ROOT]);

    answer();
    await reopened;
    expect(codex.resumed()).toEqual([ROOT, ROOT]);
    expect(codex.unsubscribed()).toEqual([ROOT]);
  });

  test("follows only the loaded subagents again after a reopen", async () => {
    const codex = setup();
    await codex.open(ROOT);
    codex.link(ROOT, CHILD);
    codex.link(CHILD, GRANDCHILD);
    await codex.release(ROOT);
    codex.setLoaded([ROOT, CHILD]);

    await codex.open(ROOT);
    expect(codex.resumed()).toEqual([ROOT, ROOT, CHILD]);

    // The next release covers the subagents again, although no new event named them.
    await codex.release(ROOT);
    expect(codex.unsubscribed().filter((threadId) => threadId === CHILD)).toHaveLength(2);
  });

  test("releases the session and reports the failure when Codex refuses the request", async () => {
    const codex = setup();
    await codex.open(ROOT);
    codex.transport.unsubscribeError = new Error("transport closed");

    await codex.release(ROOT);

    expect(codex.adapter.listLiveSessionSnapshots("runtime-live")).toEqual([]);
    expect(codex.failures).toEqual([
      `Codex could not stop following the released thread '${ROOT}'. Restart the Codex runtime if its processes stay open or subagent updates are missing. Cause: transport closed`,
    ]);
    codex.transport.unsubscribeError = null;
    await codex.open(ROOT);
    expect(codex.adapter.listLiveSessionSnapshots("runtime-live")).toHaveLength(1);
  });

  test("reports no failure when the runtime stopped after the release", async () => {
    const codex = setup();
    await codex.open(ROOT);
    codex.transport.unsubscribeError = new Error("transport closed");
    await codex.adapter.releaseSession(codexSessionRef(ROOT));
    codex.adapter.releaseRuntime("runtime-live");
    await flushCodexAdapterWork();
    expect(codex.failures).toEqual([]);
  });
});
