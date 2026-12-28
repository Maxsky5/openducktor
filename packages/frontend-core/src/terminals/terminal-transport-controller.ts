import {
  decodeTerminalProtocolFrame,
  encodeTerminalProtocolFrame,
  TERMINAL_PROTOCOL_MAX_INPUT_BYTES,
  TERMINAL_PROTOCOL_VERSION,
  type TerminalFailure,
  type TerminalListFilter,
  type TerminalListMessage,
  type TerminalRef,
  isTerminalClientMessage,
  type RunnerId,
} from "@openducktor/contracts";
import type {
  TerminalBridge,
  TerminalTransportConnection,
  TerminalTransportState,
} from "./terminal-bridge";
import {
  createTerminalTransportChannelRegistry,
  type TerminalFrameListener,
} from "./terminal-transport-channel-registry";
import { createTerminalActivityStore } from "./terminal-activity-store";
import { terminalRefKey } from "./terminal-ref";
import { TERMINAL_RECOVERY_TIMEOUT_MS } from "./constants";
import { isConnectionFailure } from "../lib/command-outcome";

export type { TerminalFrameListener } from "./terminal-transport-channel-registry";

export type TerminalTransportController = ReturnType<typeof createTerminalTransportController>;

const splitTerminalInput = (payload: Uint8Array): Uint8Array[] => {
  if (payload.byteLength === 0) return [payload];
  return Array.from(
    { length: Math.ceil(payload.byteLength / TERMINAL_PROTOCOL_MAX_INPUT_BYTES) },
    (_, index) => {
      const offset = index * TERMINAL_PROTOCOL_MAX_INPUT_BYTES;
      return payload.subarray(offset, offset + TERMINAL_PROTOCOL_MAX_INPUT_BYTES);
    },
  );
};

type TerminalConnectionState =
  | { status: "disconnected" }
  | {
      status: "connecting";
      generation: number;
      pending: Promise<TerminalTransportConnection>;
    }
  | { status: "connected"; generation: number; connection: TerminalTransportConnection }
  | { status: "disposed" };

export const createTerminalTransportController = (
  bridge: TerminalBridge,
  onStateChange: (state: TerminalTransportState) => void,
  onProtocolFailure: (failure: TerminalFailure) => void = () => undefined,
) => {
  const terminalChannels = createTerminalTransportChannelRegistry();
  const activity = createTerminalActivityStore();
  const activityListeners = new Set<() => void>();
  const lists = new Map<
    string,
    {
      runnerId: RunnerId;
      filter: TerminalListFilter;
      listener: (message: TerminalListMessage, payload: Uint8Array) => void;
      ready: boolean;
    }
  >();
  // Each attach captures a finite snapshot boundary. Later output does not extend recovery.
  const recoveries = new Map<
    string,
    { boundary: number | null; lost: boolean; failure: Error | null }
  >();
  const recoveryListeners = new Set<() => void>();
  const notifyRecovery = () => {
    for (const listener of recoveryListeners) listener();
  };
  let connectionState: TerminalConnectionState = { status: "disconnected" };
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let connectionGeneration = 0;
  const emptyPayload: Uint8Array = new Uint8Array(0);

  const reportConnectionFailure = (cause: unknown): void => {
    // The connection indicator reports a lost host, and the transport reconnects.
    if (isConnectionFailure(cause)) return;
    onProtocolFailure({
      code: "protocol_error",
      message: cause instanceof Error ? cause.message : String(cause),
    });
  };

  const closeConnection = async (
    activeConnection: TerminalTransportConnection | null,
  ): Promise<void> => {
    await activeConnection?.close();
  };

  const activeConnection = (): TerminalTransportConnection | null =>
    connectionState.status === "connected" ? connectionState.connection : null;
  const isDisposed = (): boolean => connectionState.status === "disposed";

  const getConnection = async (): Promise<TerminalTransportConnection> => {
    const state = connectionState;
    if (state.status === "connected") return state.connection;
    if (state.status !== "connecting") throw new Error("Terminal transport is disconnected.");
    const connected = await state.pending;
    if (connectionState.status !== "connected" || connectionState.connection !== connected)
      throw new Error("Terminal transport is disconnected.");
    return connected;
  };

  const send = async (
    message: Parameters<typeof encodeTerminalProtocolFrame>[0]["message"],
    payload: Uint8Array = emptyPayload,
  ): Promise<void> => {
    const frame = encodeTerminalProtocolFrame({ message, payload });
    const connection = await getConnection();
    try {
      await connection.send(frame);
    } catch (cause) {
      if (connectionState.status === "connected" && connectionState.connection === connection) {
        transitionToDisconnected({ cause });
      }
      throw cause;
    }
  };

  const enqueueTerminalOperation = (
    terminal: TerminalRef,
    operation: () => Promise<void>,
  ): Promise<void> => terminalChannels.enqueue(terminal, operation);

  const sendResize = (terminal: TerminalRef, columns: number, rows: number): Promise<void> =>
    enqueueTerminalOperation(terminal, () =>
      send({
        version: TERMINAL_PROTOCOL_VERSION,
        type: "resize",
        runnerId: terminal.runnerId,
        terminalId: terminal.terminalId,
        columns,
        rows,
      }),
    );

  const attach = (terminal: TerminalRef): Promise<void> => {
    recoveries.set(terminalRefKey(terminal), { boundary: null, lost: false, failure: null });
    return enqueueTerminalOperation(terminal, () =>
      send({
        version: TERMINAL_PROTOCOL_VERSION,
        type: "attach",
        runnerId: terminal.runnerId,
        terminalId: terminal.terminalId,
        lastConsumedSequence: terminalChannels.lastConsumedSequence(terminal),
      }),
    );
  };
  /** Attaches a terminal and sends its last grid again. */
  const attachWithGrid = (terminal: TerminalRef): Promise<void>[] => {
    const attached = attach(terminal);
    const grid = terminalChannels.grid(terminal);
    return grid ? [attached, sendResize(terminal, grid.columns, grid.rows)] : [attached];
  };
  const handleFrame = (frame: Uint8Array): void => {
    const decoded = decodeTerminalProtocolFrame(frame);
    if (isTerminalClientMessage(decoded.message)) {
      throw new Error("Terminal transport received a client-directed frame.");
    }
    if (
      decoded.message.type === "list_snapshot_start" ||
      decoded.message.type === "list_snapshot_end" ||
      decoded.message.type === "list_updated" ||
      decoded.message.type === "list_removed"
    ) {
      const list = lists.get(decoded.message.subscriptionId);
      if (list) {
        list.listener(decoded.message, decoded.payload);
        if (decoded.message.type === "list_snapshot_start") list.ready = false;
        if (decoded.message.type === "list_snapshot_end") list.ready = true;
        notifyRecovery();
      }
      return;
    }
    if (
      decoded.message.type === "activity_snapshot_start" ||
      decoded.message.type === "activity_snapshot_end" ||
      decoded.message.type === "activity_updated" ||
      decoded.message.type === "activity_removed"
    ) {
      activity.apply(decoded.message);
      return;
    }
    const { runnerId, terminalId } = decoded.message;
    if (runnerId === undefined || terminalId === undefined) {
      // Only a protocol error of the connection names no terminal.
      if (decoded.message.type === "protocol_error")
        transitionToDisconnected({ failure: decoded.message.failure });
      return;
    }
    const terminal = { runnerId, terminalId };
    const key = terminalRefKey(terminal);
    // After a detach and a new attach, output of the earlier attachment can arrive before the new
    // snapshot. The new attachment replays from the last ACK, so that output is not needed.
    if (
      recoveries.get(key)?.boundary === null &&
      (decoded.message.type === "output" || decoded.message.type === "screen_restore")
    )
      return;
    for (const listener of terminalChannels.listeners(terminal)) {
      listener(decoded.message, decoded.payload);
    }
    const recovery = recoveries.get(key);
    if (recovery) {
      if (decoded.message.type === "snapshot")
        recovery.boundary = decoded.message.snapshotSequenceEnd;
      else if (decoded.message.type === "terminal_forgotten") recovery.lost = true;
      else if (decoded.message.type === "protocol_error") {
        if (["terminal_forgotten", "terminal_not_found"].includes(decoded.message.failure.code))
          recovery.lost = true;
        else recovery.failure = new Error(decoded.message.failure.message);
      } else if (decoded.message.type === "output_overflow") {
        recovery.failure = new Error(
          "Terminal output overflowed. Close this tab and create a new terminal.",
        );
      }
      notifyRecovery();
    }
  };

  const scheduleReconnect = (): void => {
    if (connectionState.status !== "disconnected" || reconnectTimer) return;
    const delayMs = reconnectAttempt === 0 ? 0 : Math.min(250 * 2 ** (reconnectAttempt - 1), 2_000);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void establishConnection(false).catch(() => scheduleReconnect());
    }, delayMs);
  };

  function transitionToDisconnected({
    failure,
    cause,
  }: {
    failure?: TerminalFailure;
    cause?: unknown;
  } = {}): void {
    if (connectionState.status === "disposed" || connectionState.status === "disconnected") return;
    const failedConnection = activeConnection();
    connectionGeneration += 1;
    connectionState = { status: "disconnected" };
    recoveries.clear();
    notifyRecovery();
    activity.disconnected(failure?.message ?? (cause instanceof Error ? cause.message : undefined));
    onStateChange("disconnected");
    if (failure) onProtocolFailure(failure);
    if (cause !== undefined) reportConnectionFailure(cause);
    void closeConnection(failedConnection).then(scheduleReconnect, (closeCause) => {
      reportConnectionFailure(closeCause);
      scheduleReconnect();
    });
  }

  const establishConnection = async (replaceExisting: boolean): Promise<void> => {
    if (connectionState.status === "disposed")
      throw new Error("Terminal transport controller is disposed.");
    if (!replaceExisting && connectionState.status !== "disconnected") {
      if (connectionState.status === "connecting") await connectionState.pending;
      return;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    connectionGeneration += 1;
    const generation = connectionGeneration;
    const previousConnection = activeConnection();
    connectionState = { status: "disconnected" };
    if (replaceExisting && previousConnection) await closeConnection(previousConnection);
    const pending = Promise.resolve().then(() =>
      bridge.connect(
        (frame) => {
          if (!isDisposed() && generation === connectionGeneration) {
            try {
              handleFrame(frame);
            } catch (cause) {
              transitionToDisconnected({ cause });
            }
          }
        },
        (state) => {
          if (connectionState.status === "disposed" || generation !== connectionGeneration) return;
          if (state === "disconnected") {
            transitionToDisconnected();
          } else {
            onStateChange(state);
          }
        },
        (failure) => {
          if (connectionState.status === "disposed" || generation !== connectionGeneration) return;
          transitionToDisconnected({ failure });
        },
      ),
    );
    connectionState = { status: "connecting", generation, pending };
    let connected: TerminalTransportConnection;
    try {
      connected = await pending;
    } catch (cause) {
      if (!isDisposed() && generation === connectionGeneration) {
        reportConnectionFailure(cause);
        connectionState = { status: "disconnected" };
        activity.disconnected(cause instanceof Error ? cause.message : String(cause));
        onStateChange("disconnected");
        scheduleReconnect();
      }
      throw cause;
    }
    if (isDisposed() || generation !== connectionGeneration) {
      await closeConnection(connected);
      return;
    }
    connectionState = { status: "connected", generation, connection: connected };
    const attachments = terminalChannels.activeTerminals().flatMap(attachWithGrid);
    if (activityListeners.size > 0)
      attachments.push(send({ version: TERMINAL_PROTOCOL_VERSION, type: "observe_activity" }));
    for (const [subscriptionId, list] of lists) {
      list.ready = false;
      attachments.push(
        send({
          version: TERMINAL_PROTOCOL_VERSION,
          type: "observe_list",
          subscriptionId,
          runnerId: list.runnerId,
          filter: list.filter,
        }),
      );
    }
    try {
      await Promise.all(attachments);
      reconnectAttempt = 0;
    } catch (cause) {
      transitionToDisconnected({ cause });
      throw cause;
    }
  };

  const connect = (): Promise<void> => establishConnection(true);
  const stopRecovery = bridge.subscribeRecovery?.((signal, watchRunners) => {
    const required = terminalChannels.activeTerminals();
    const requiredLists = [...lists.keys()];
    if (required.length === 0 && requiredLists.length === 0) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let established = false;
      let online: Set<RunnerId> | undefined;
      const available = (runnerId: RunnerId) => !online || online.has(runnerId);
      const finish = (cause?: unknown) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", aborted);
        recoveryListeners.delete(check);
        if (cause !== undefined) reject(cause);
        else resolve();
      };
      const aborted = () => finish(signal.reason);
      const check = () => {
        if (!established) return;
        if (connectionState.status !== "connected") {
          finish(new Error("Terminal transport disconnected during recovery."));
          return;
        }
        for (const terminal of required) {
          if (!available(terminal.runnerId) || terminalChannels.listeners(terminal).size === 0)
            continue;
          const recovery = recoveries.get(terminalRefKey(terminal));
          if (recovery?.failure) {
            finish(recovery.failure);
            return;
          }
          if (recovery?.lost) continue;
          if (
            recovery?.boundary === null ||
            recovery === undefined ||
            (terminalChannels.lastConsumedSequence(terminal) ?? 0) < recovery.boundary
          )
            return;
        }
        for (const id of requiredLists) {
          const list = lists.get(id);
          if (list && available(list.runnerId) && !list.ready) return;
        }
        finish();
      };
      const timer = setTimeout(
        () =>
          finish(
            new Error(
              "Terminal restoration timed out. Check the host and WebSocket proxy, then retry.",
            ),
          ),
        TERMINAL_RECOVERY_TIMEOUT_MS,
      );
      recoveryListeners.add(check);
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) {
        aborted();
        return;
      }
      const coverage = watchRunners?.(({ runners }) => {
        online = new Set(
          runners.filter((runner) => runner.status === "online").map((runner) => runner.runnerId),
        );
        check();
      });
      void Promise.all([establishConnection(false), coverage]).then(() => {
        established = true;
        check();
      }, finish);
    });
  });
  const reportTransportFailure = (cause: unknown): void => {
    transitionToDisconnected({ cause });
  };
  const sendDetach = (terminal: TerminalRef): void => {
    void enqueueTerminalOperation(terminal, () =>
      send({
        version: TERMINAL_PROTOCOL_VERSION,
        type: "detach",
        runnerId: terminal.runnerId,
        terminalId: terminal.terminalId,
      }),
    ).catch(reportTransportFailure);
  };
  const cancelClose = (terminal: TerminalRef): void => {
    const shouldDetach = terminalChannels.cancelClose(terminal);
    if (!shouldDetach || connectionState.status !== "connected") return;
    sendDetach(terminal);
  };

  return {
    connect,
    readActivity: activity.read,
    /** Observes the terminal list of one owner on one runner. */
    subscribeList(
      runnerId: RunnerId,
      filter: TerminalListFilter,
      listener: (message: TerminalListMessage, payload: Uint8Array) => void,
    ): () => void {
      const subscriptionId = globalThis.crypto.randomUUID();
      lists.set(subscriptionId, { runnerId, filter, listener, ready: false });
      if (connectionState.status === "connected")
        void send({
          version: TERMINAL_PROTOCOL_VERSION,
          type: "observe_list",
          subscriptionId,
          runnerId,
          filter,
        }).catch(reportTransportFailure);
      return () => {
        lists.delete(subscriptionId);
        notifyRecovery();
        if (connectionState.status === "connected")
          void send({
            version: TERMINAL_PROTOCOL_VERSION,
            type: "unobserve_list",
            subscriptionId,
          }).catch(reportTransportFailure);
      };
    },
    subscribeActivity(listener: () => void): () => void {
      const first = activityListeners.size === 0;
      activityListeners.add(listener);
      const stop = activity.subscribe(listener);
      if (first && connectionState.status === "connected") {
        activity.loading();
        void send({ version: TERMINAL_PROTOCOL_VERSION, type: "observe_activity" }).catch(
          reportTransportFailure,
        );
      }
      return () => {
        stop();
        activityListeners.delete(listener);
        if (activityListeners.size === 0 && connectionState.status === "connected")
          void send({ version: TERMINAL_PROTOCOL_VERSION, type: "unobserve_activity" }).catch(
            reportTransportFailure,
          );
      };
    },
    subscribe(terminal: TerminalRef, listener: TerminalFrameListener): () => void {
      const shouldAttach = terminalChannels.addListener(terminal, listener);
      if (shouldAttach && connectionState.status === "connected")
        void Promise.all(attachWithGrid(terminal)).catch(reportTransportFailure);
      return () => {
        const { lastListenerRemoved, wasClosing } = terminalChannels.removeListener(
          terminal,
          listener,
        );
        if (lastListenerRemoved) {
          recoveries.delete(terminalRefKey(terminal));
          notifyRecovery();
        }
        if (lastListenerRemoved && connectionState.status === "connected" && !wasClosing)
          sendDetach(terminal);
      };
    },
    write: (terminal: TerminalRef, payload: Uint8Array) =>
      enqueueTerminalOperation(terminal, async () => {
        const inputMessage = {
          version: TERMINAL_PROTOCOL_VERSION,
          type: "input" as const,
          runnerId: terminal.runnerId,
          terminalId: terminal.terminalId,
        };
        await splitTerminalInput(payload).reduce(
          (previousSend, chunk) => previousSend.then(() => send(inputMessage, chunk)),
          Promise.resolve(),
        );
      }),
    resize: (terminal: TerminalRef, columns: number, rows: number): Promise<void> => {
      if (terminalChannels.listeners(terminal).size > 0) {
        terminalChannels.setGrid(terminal, { columns, rows });
        // The reconnect attaches the terminal again and then sends this grid.
        if (connectionState.status === "disconnected") return Promise.resolve();
      }
      return sendResize(terminal, columns, rows);
    },
    acknowledge: async (terminal: TerminalRef, sequenceEnd: number) => {
      if (!terminalChannels.advanceConsumedSequence(terminal, sequenceEnd)) return;
      await enqueueTerminalOperation(terminal, () =>
        send({
          version: TERMINAL_PROTOCOL_VERSION,
          type: "ack",
          runnerId: terminal.runnerId,
          terminalId: terminal.terminalId,
          sequenceEnd,
        }),
      );
      notifyRecovery();
    },
    async closeTerminal<Result extends { closed: boolean }>(
      terminal: TerminalRef,
      closeHostTerminal: () => Promise<Result>,
    ): Promise<Result> {
      terminalChannels.beginClose(terminal);
      try {
        const result = await closeHostTerminal();
        if (!result.closed) {
          cancelClose(terminal);
          return result;
        }
        terminalChannels.completeClose(terminal);
        return result;
      } catch (cause) {
        cancelClose(terminal);
        throw cause;
      }
    },
    releaseEmulator(terminal: TerminalRef): void {
      terminalChannels.releaseEmulator(terminal);
    },
    async dispose(): Promise<void> {
      stopRecovery?.();
      connectionGeneration += 1;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      const connectionToClose = activeConnection();
      connectionState = { status: "disposed" };
      notifyRecovery();
      recoveries.clear();
      terminalChannels.clear();
      activity.clear();
      activityListeners.clear();
      lists.clear();
      onStateChange("disconnected");
      await closeConnection(connectionToClose);
    },
  };
};
