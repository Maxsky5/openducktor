import type {
  AgentSessionLiveEnvelope,
  LiveSubagentRun,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { runnerWorkspaceKey } from "@openducktor/core";
import { useSyncExternalStore } from "react";
import { createStore } from "zustand/vanilla";
import { useClientConnection } from "../connection/client-connection-react";
import { perConnection } from "../lib/per-connection";

type Snapshot = { runs: readonly LiveSubagentRun[] };
const EMPTY: Snapshot = { runs: [] };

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
    else updated.set(key, { runs });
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
