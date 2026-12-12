import type { TerminalRef, TerminalServerMessage } from "@openducktor/contracts";
import { terminalRefKey } from "./terminal-ref";

export type TerminalFrameListener = (message: TerminalServerMessage, payload: Uint8Array) => void;

type TerminalGrid = { columns: number; rows: number };

type TerminalChannel = {
  ref: TerminalRef;
  listeners: Set<TerminalFrameListener>;
  consumedSequence: number | null;
  /**
   * The last grid that this client sent. After a detach or a reconnect, another client can have
   * changed the host grid, so each attach sends this grid again.
   */
  grid: TerminalGrid | null;
  operationQueue: Promise<void> | null;
  isClosing: boolean;
  discardQueuedOperations: boolean;
};

type RemoveTerminalListenerResult = {
  lastListenerRemoved: boolean;
  wasClosing: boolean;
};

export const createTerminalTransportChannelRegistry = () => {
  const channels = new Map<string, TerminalChannel>();

  const getOrCreate = (ref: TerminalRef): TerminalChannel => {
    const key = terminalRefKey(ref);
    const current = channels.get(key);
    if (current) return current;
    const channel: TerminalChannel = {
      ref: { runnerId: ref.runnerId, terminalId: ref.terminalId },
      listeners: new Set(),
      consumedSequence: null,
      grid: null,
      operationQueue: null,
      isClosing: false,
      discardQueuedOperations: false,
    };
    channels.set(key, channel);
    return channel;
  };

  const forgetIfUnused = (channel: TerminalChannel): void => {
    if (
      channel.listeners.size === 0 &&
      channel.consumedSequence === null &&
      channel.grid === null &&
      channel.operationQueue === null &&
      !channel.isClosing &&
      !channel.discardQueuedOperations
    ) {
      channels.delete(terminalRefKey(channel.ref));
    }
  };

  return {
    listeners(ref: TerminalRef): ReadonlySet<TerminalFrameListener> {
      return channels.get(terminalRefKey(ref))?.listeners ?? new Set();
    },
    activeTerminals(): TerminalRef[] {
      const terminals: TerminalRef[] = [];
      for (const channel of channels.values()) {
        if (channel.listeners.size > 0) terminals.push(channel.ref);
      }
      return terminals;
    },
    addListener(ref: TerminalRef, listener: TerminalFrameListener): boolean {
      const channel = getOrCreate(ref);
      const isFirstListener = channel.listeners.size === 0;
      channel.listeners.add(listener);
      return isFirstListener;
    },
    removeListener(
      ref: TerminalRef,
      listener: TerminalFrameListener,
    ): RemoveTerminalListenerResult {
      const channel = channels.get(terminalRefKey(ref));
      if (!channel) return { lastListenerRemoved: false, wasClosing: false };
      channel.listeners.delete(listener);
      if (channel.listeners.size > 0) {
        return { lastListenerRemoved: false, wasClosing: false };
      }
      const wasClosing = channel.isClosing;
      if (!channel.operationQueue) {
        channel.discardQueuedOperations = false;
      }
      forgetIfUnused(channel);
      return { lastListenerRemoved: true, wasClosing };
    },
    lastConsumedSequence(ref: TerminalRef): number | null {
      return channels.get(terminalRefKey(ref))?.consumedSequence ?? null;
    },
    advanceConsumedSequence(ref: TerminalRef, sequenceEnd: number): boolean {
      const channel = getOrCreate(ref);
      if (channel.consumedSequence !== null && sequenceEnd <= channel.consumedSequence)
        return false;
      channel.consumedSequence = sequenceEnd;
      return true;
    },
    grid(ref: TerminalRef): TerminalGrid | null {
      return channels.get(terminalRefKey(ref))?.grid ?? null;
    },
    setGrid(ref: TerminalRef, grid: TerminalGrid): void {
      getOrCreate(ref).grid = grid;
    },
    enqueue(ref: TerminalRef, operation: () => Promise<void>): Promise<void> {
      const channel = getOrCreate(ref);
      const run = (): Promise<void> =>
        channel.discardQueuedOperations ? Promise.resolve() : operation();
      const pending = channel.operationQueue ? channel.operationQueue.then(run) : run();
      channel.operationQueue = pending;
      const clearCompletedOperation = (): void => {
        if (channel.operationQueue !== pending) return;
        channel.operationQueue = null;
        if (channel.listeners.size === 0) {
          channel.discardQueuedOperations = false;
        }
        forgetIfUnused(channel);
      };
      void pending.then(clearCompletedOperation, clearCompletedOperation);
      return pending;
    },
    beginClose(ref: TerminalRef): void {
      getOrCreate(ref).isClosing = true;
    },
    cancelClose(ref: TerminalRef): boolean {
      const channel = channels.get(terminalRefKey(ref));
      if (!channel) return false;
      channel.isClosing = false;
      const shouldDetach = channel.listeners.size === 0;
      forgetIfUnused(channel);
      return shouldDetach;
    },
    completeClose(ref: TerminalRef): void {
      const channel = getOrCreate(ref);
      channel.isClosing = channel.listeners.size > 0;
      channel.consumedSequence = null;
      channel.grid = null;
      channel.discardQueuedOperations = channel.operationQueue !== null;
      forgetIfUnused(channel);
    },
    releaseEmulator(ref: TerminalRef): void {
      const channel = channels.get(terminalRefKey(ref));
      if (!channel || channel.listeners.size > 1) return;
      channel.consumedSequence = null;
      channel.grid = null;
      forgetIfUnused(channel);
    },
    clear(): void {
      channels.clear();
    },
  };
};
