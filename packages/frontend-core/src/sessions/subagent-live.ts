import type {
  AgentSessionLiveEnvelope,
  LiveSubagentRun,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { agentChatKey, runnerWorkspaceKey } from "@openducktor/core";
import { useSyncExternalStore } from "react";
import { createStore } from "zustand/vanilla";
import { useClientConnection } from "../connection/client-connection-react";
import { groupByKey } from "../lib/group-by-key";
import { perConnection } from "../lib/per-connection";
import { sameItems } from "../lib/same-items";

type Run = LiveSubagentRun["run"];
type Snapshot = {
  runs: readonly LiveSubagentRun[];
  /** The runs of each parent chat, by chat key. */
  byChat: ReadonlyMap<string, readonly Run[]>;
};
const EMPTY: Snapshot = { runs: [], byChat: new Map() };
const NO_RUNS: readonly Run[] = [];

/** Groups the runs by parent chat. A chat whose runs did not change keeps its list. */
const groupByChat = (
  runs: readonly LiveSubagentRun[],
  previous: Snapshot["byChat"],
): Snapshot["byChat"] => {
  const byChat = new Map<string, readonly Run[]>();
  for (const [key, items] of groupByKey(runs, ({ parent }) => agentChatKey(parent))) {
    const next = items.map(({ run }) => run);
    const last = previous.get(key);
    byChat.set(key, last && sameItems(last, next) ? last : next);
  }
  return byChat;
};

export function createSubagentLiveStore() {
  const store = createStore<ReadonlyMap<string, Snapshot>>(() => new Map());
  const read = (scope: RunnerWorkspaceRef) =>
    store.getState().get(runnerWorkspaceKey(scope)) ?? EMPTY;
  function replace(scope: RunnerWorkspaceRef, runs: readonly LiveSubagentRun[]) {
    const key = runnerWorkspaceKey(scope);
    const current = store.getState();
    if (!runs.length && !current.has(key)) return;
    const updated = new Map(current);
    if (!runs.length) updated.delete(key);
    else updated.set(key, { runs, byChat: groupByChat(runs, read(scope).byChat) });
    store.setState(updated, true);
  }
  function observe(event: AgentSessionLiveEnvelope) {
    if (event.type === "snapshot") replace(event, event.subagentRuns ?? []);
    if (event.type === "subagent_run_changed") {
      const { parent, run } = event;
      const runs = [...read(event).runs];
      const index = runs.findIndex(
        (item) => item.run.subagentId === run.subagentId && item.run.runId === run.runId,
      );
      runs[index < 0 ? runs.length : index] = { parent, run };
      replace(event, runs);
    }
    if (event.type === "subagent_link_changed" && event.link === null) {
      replace(
        event,
        read(event).runs.filter(({ run }) => run.subagentId !== event.subagentId),
      );
    }
  }
  return {
    read,
    /** The runs of one chat. The list keeps its identity while the runs of other chats change. */
    readChat: (scope: RunnerWorkspaceRef, chatKey: string) =>
      read(scope).byChat.get(chatKey) ?? NO_RUNS,
    getState: store.getState,
    subscribe: store.subscribe,
    observe,
    clear: (scope: RunnerWorkspaceRef) => replace(scope, []),
  };
}

export const subagentLive = perConnection(createSubagentLiveStore);

export function useSubagentRuns(scope: RunnerWorkspaceRef | null) {
  const store = subagentLive(useClientConnection());
  const read = () => (scope ? store.read(scope) : EMPTY);
  return useSyncExternalStore(store.subscribe, read, read);
}

/** The runs of one chat. The runs of other chats do not render the reader again. */
export function useChatSubagentRuns(scope: RunnerWorkspaceRef | null, chatKey: string | null) {
  const store = subagentLive(useClientConnection());
  const read = () => (scope && chatKey !== null ? store.readChat(scope, chatKey) : NO_RUNS);
  return useSyncExternalStore(store.subscribe, read, read);
}
