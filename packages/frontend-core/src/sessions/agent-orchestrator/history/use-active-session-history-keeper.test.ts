import "../../../test-support/dom-environment";
import { expect, test } from "bun:test";
import { createRuntimeHookHarness } from "../../../test-support/runtime-hook-harness";
import { createAgentSessionFixture } from "../../../test-support/shared-test-fixtures";
import { readyAgentSessionReadModelLoadState } from "../../../types/agent-session-read-model";
import { createAgentSessionsStore } from "../../agent-sessions-store";
import { useActiveSessionHistoryKeeper } from "./active-session-history-keeper";

test("keeps one history read in flight across model updates and resumes when another runner is ready", async () => {
  const sessionStore = createAgentSessionsStore("/repo");
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  for (const runnerId of [first, second]) {
    sessionStore.replaceSession(
      createAgentSessionFixture({
        runnerId,
        externalSessionId: runnerId,
        status: "running",
        historyLoadState: "not_requested",
      }),
    );
  }
  const ready = readyAgentSessionReadModelLoadState("workspace-1");
  const model = (...ids: string[]) => ({
    sessionReadModelLoadState: ready,
    runnerLoadStates: new Map(ids.map((id) => [id, ready])),
  });
  const pending = Promise.withResolvers<null>();
  const reads: string[] = [];
  const loadHistory = async ({ runnerId }: { runnerId: string }) => {
    reads.push(runnerId);
    return runnerId === first ? pending.promise : null;
  };
  const keeper = createRuntimeHookHarness(
    (readModel: ReturnType<typeof model>) =>
      useActiveSessionHistoryKeeper({ sessionStore, loadHistory, readModel }),
    model(),
  );
  await keeper.mount();
  try {
    expect(reads).toEqual([]);
    await keeper.update(model(first));
    expect(reads).toEqual([first]);
    await keeper.update(model(first));
    await keeper.update(model(first, second));
    expect(reads).toEqual([first]);
    await keeper.run(() => pending.resolve(null));
    expect(reads).toEqual([first, second]);
    await keeper.update(model(first, second));
    expect(reads).toEqual([first, second]);
  } finally {
    pending.resolve(null);
    await keeper.unmount();
  }
});
