import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { useCallback, useSyncExternalStore } from "react";

/**
 * The live state of transcript rows that changes apart from their messages: the Assistant
 * Message that streams now, pending input and delegated runs. A row reads only its
 * own value, so a change renders only the rows whose value changed, not every row in the list.
 */
export type RowStateStore = {
  set: (
    streamingMessageId: string | null,
    subagentPendingCounts: SubagentPendingCounts,
    managed: readonly SubagentMeta[] | null,
  ) => void;
  subagent: (meta: SubagentMeta) => SubagentMeta;
  isStreaming: (messageId: string) => boolean;
  subagentPendingCount: (sessionKey: string) => number;
  subscribe: (listener: () => void) => () => void;
};

type SubagentPendingCounts = Readonly<Record<string, number>>;

// An inventory refresh can replace a card even if the run, child and controls stay the same.
const sameCard = (previous: SubagentMeta, next: SubagentMeta) =>
  previous.managed?.run === next.managed?.run &&
  previous.managed?.child === next.managed?.child &&
  previous.managed?.controls?.runnerId === next.managed?.controls?.runnerId &&
  previous.managed?.controls?.workspaceId === next.managed?.controls?.workspaceId &&
  previous.externalSessionId === next.externalSessionId &&
  previous.agent === next.agent &&
  previous.status === next.status;

export const createRowStateStore = (): RowStateStore => {
  let streamingMessageId: string | null = null;
  let counts: SubagentPendingCounts = {};
  let cards = new Map<string, SubagentMeta>();
  const latest = new Map<string, SubagentMeta>();
  const listeners = new Set<() => void>();
  return {
    set(nextStreamingMessageId, nextCounts, managed) {
      let changed = nextStreamingMessageId !== streamingMessageId || nextCounts !== counts;
      if (cards.size || managed?.length) {
        const next = new Map<string, SubagentMeta>();
        latest.clear();
        for (const meta of managed ?? []) {
          const previous = cards.get(meta.correlationKey);
          const card = previous && sameCard(previous, meta) ? previous : meta;
          if (card !== previous) changed = true;
          next.set(card.correlationKey, card);
          if (card.managed?.run) latest.set(card.managed.subagentId, card);
        }
        if (cards.size !== next.size) changed = true;
        cards = next;
      }
      if (!changed) return;
      streamingMessageId = nextStreamingMessageId;
      counts = nextCounts;
      for (const listener of Array.from(listeners)) listener();
    },
    subagent(meta) {
      if (!meta.managed) return meta;
      const current = cards.get(meta.correlationKey);
      if (current || meta.managed.run) return current ?? meta;
      return latest.get(meta.managed.subagentId) ?? meta;
    },
    isStreaming: (messageId) => messageId === streamingMessageId,
    subagentPendingCount: (sessionKey) => counts[sessionKey] ?? 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

/** A held transcript still shows current requests, actions and timing for each delegated run. */
export function useSubagentMeta(store: RowStateStore, meta: SubagentMeta): SubagentMeta {
  const read = useCallback(() => store.subagent(meta), [meta, store]);
  return useSyncExternalStore(store.subscribe, read, read);
}

/** True while the message streams. */
export const useMessageStreaming = (store: RowStateStore, messageId: string): boolean => {
  const read = useCallback(() => store.isStreaming(messageId), [messageId, store]);
  return useSyncExternalStore(store.subscribe, read, read);
};

/** The pending input count of a Subagent session, or 0 for a row without a Subagent session. */
export const useSubagentPendingCount = (
  store: RowStateStore,
  sessionKey: string | null,
): number => {
  const read = useCallback(
    () => (sessionKey === null ? 0 : store.subagentPendingCount(sessionKey)),
    [sessionKey, store],
  );
  return useSyncExternalStore(store.subscribe, read, read);
};
