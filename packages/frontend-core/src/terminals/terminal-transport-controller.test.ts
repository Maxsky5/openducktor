import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { describe, expect, jest, test } from "bun:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import {
  decodeTerminalProtocolFrame,
  encodeTerminalProtocolFrame,
  TERMINAL_PROTOCOL_MAX_INPUT_BYTES,
  TERMINAL_PROTOCOL_VERSION,
  type TerminalFailure,
} from "@openducktor/contracts";
import type {
  TerminalBridge,
  TerminalTransportConnection,
  TerminalTransportState,
} from "./terminal-bridge";
import { createTerminalTransportController } from "./terminal-transport-controller";
import { HostUnreachableError } from "@openducktor/host-client";

interface BridgeCallbacksContract {
  reportFailure: ((failure: TerminalFailure) => void) | undefined;
}

const terminalId = "terminal-1";

describe("createTerminalTransportController", () => {
  test("restores list subscriptions and waits for their replacement snapshots during recovery", async () => {
    let recover: ((signal: AbortSignal) => Promise<void>) | undefined;
    const receivers: Array<(frame: Uint8Array) => void> = [];
    const states: Array<(state: TerminalTransportState) => void> = [];
    const sent: Uint8Array[] = [];
    const replacementObservation = Promise.withResolvers<void>();
    const controller = createTerminalTransportController(
      {
        subscribeRecovery: (listener) => {
          recover = listener;
          return () => {};
        },
        connect: async (onFrame, onState) => {
          receivers.push(onFrame);
          states.push(onState);
          return {
            send: async (frame) => {
              sent.push(frame);
              if (receivers.length === 2) replacementObservation.resolve();
            },
            close: () => undefined,
          };
        },
      },
      () => {},
    );
    const stop = controller.subscribeList(TEST_RUNNER_ID, { kind: "unassociated" }, () => {});
    const abort = new AbortController();
    let restoration: Promise<void> | undefined;
    try {
      await controller.connect();
      states[0]?.("disconnected");
      if (!recover) throw new Error("The terminal controller did not join recovery.");
      let completed = false;
      restoration = recover(abort.signal).then(() => {
        completed = true;
      });
      await replacementObservation.promise;
      expect(receivers).toHaveLength(2);
      expect(completed).toBe(false);
      const observations = sent
        .map((frame) => decodeTerminalProtocolFrame(frame).message)
        .filter((message) => message.type === "observe_list");
      expect(observations).toHaveLength(2);
      const latest = observations.at(-1);
      if (latest?.type !== "observe_list")
        throw new Error("The list was not observed after reconnect.");
      const emit = (type: "list_snapshot_start" | "list_snapshot_end") =>
        receivers[1]?.(
          encodeTerminalProtocolFrame({
            message:
              type === "list_snapshot_start"
                ? {
                    version: TERMINAL_PROTOCOL_VERSION,
                    type,
                    subscriptionId: latest.subscriptionId,
                    hostInstanceId: "replacement-host",
                    revision: 1,
                  }
                : {
                    version: TERMINAL_PROTOCOL_VERSION,
                    type,
                    subscriptionId: latest.subscriptionId,
                  },
            payload: new Uint8Array(),
          }),
        );
      emit("list_snapshot_start");
      await nextTurn();
      expect(completed).toBe(false);
      emit("list_snapshot_end");
      await restoration;
      expect(completed).toBe(true);
    } finally {
      abort.abort(new Error("Test finished"));
      await restoration?.catch(() => undefined);
      stop();
      await controller.dispose();
    }
  });

  test("surfaces a bridge transport failure before reconnecting", async () => {
    const bridgeCallbacks: BridgeCallbacksContract = { reportFailure: undefined };
    const failures: TerminalFailure[] = [];
    const bridge: TerminalBridge = {
      connect: async (_onFrame, _onStateChange, onFailure?: (failure: TerminalFailure) => void) => {
        bridgeCallbacks.reportFailure = onFailure;
        return {
          send: async () => undefined,
          close: () => undefined,
        };
      },
    };
    const controller = createTerminalTransportController(
      bridge,
      () => undefined,
      (failure) => failures.push(failure),
    );
    await controller.connect();

    const reportFailure = bridgeCallbacks.reportFailure;
    if (!reportFailure)
      throw new Error("Expected the controller to bind a transport failure callback.");
    reportFailure({
      code: "protocol_error",
      message: "Terminal outbound queue limit exceeded.",
    });

    expect(failures).toEqual([
      {
        code: "protocol_error",
        message: "Terminal outbound queue limit exceeded.",
      },
    ]);
    await controller.dispose();
  });

  test("waits for an in-flight connection before sending the initial resize", async () => {
    const sent: Uint8Array[] = [];
    let resolveConnection = (_connection: TerminalTransportConnection): void => {
      throw new Error("Terminal bridge connection was not requested.");
    };
    const bridge: TerminalBridge = {
      connect: () =>
        new Promise((resolve) => {
          resolveConnection = resolve;
        }),
    };
    const controller = createTerminalTransportController(bridge, () => {});

    const connecting = controller.connect();
    const resizing = controller.resize({ runnerId: TEST_RUNNER_ID, terminalId }, 120, 40);
    await Promise.resolve();
    expect(sent).toHaveLength(0);

    resolveConnection({
      send: async (frame) => {
        sent.push(frame);
      },
      close: () => {},
    });
    await Promise.all([connecting, resizing]);

    const resizeFrame = sent[0];
    if (!resizeFrame) throw new Error("Expected the initial resize frame.");
    expect(decodeTerminalProtocolFrame(resizeFrame).message).toEqual({
      version: TERMINAL_PROTOCOL_VERSION,
      runnerId: TEST_RUNNER_ID,
      type: "resize",
      terminalId,
      columns: 120,
      rows: 40,
    });
  });

  test("waits for attach before sending resize or input", async () => {
    let releaseAttach = (): void => {
      throw new Error("The attach frame was not sent.");
    };
    const attachBlocked = new Promise<void>((resolve) => {
      releaseAttach = resolve;
    });
    const operations: string[] = [];
    const bridge: TerminalBridge = {
      connect: async () => ({
        send: async (frame) => {
          const message = decodeTerminalProtocolFrame(frame).message;
          operations.push(message.type);
          if (message.type === "attach") await attachBlocked;
        },
        close: () => {},
      }),
    };
    const controller = createTerminalTransportController(bridge, () => {});
    await controller.connect();

    controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, () => {});
    const resizing = controller.resize({ runnerId: TEST_RUNNER_ID, terminalId }, 120, 40);
    const writing = controller.write({ runnerId: TEST_RUNNER_ID, terminalId }, new Uint8Array([1]));
    await Promise.resolve();
    expect(operations).toEqual(["attach"]);

    releaseAttach();
    await Promise.all([resizing, writing]);
    expect(operations).toEqual(["attach", "resize", "input"]);
  });

  test("chunks oversized input without reordering its bytes", async () => {
    const sent: Uint8Array[] = [];
    let releaseFirstChunk = (): void => {
      throw new Error("The first terminal input chunk was not sent.");
    };
    const firstChunkBlocked = new Promise<void>((resolve) => {
      releaseFirstChunk = resolve;
    });
    const bridge: TerminalBridge = {
      connect: async () => ({
        send: async (frame) => {
          sent.push(frame);
          if (sent.length === 1) await firstChunkBlocked;
        },
        close: () => undefined,
      }),
    };
    const controller = createTerminalTransportController(bridge, () => undefined);
    await controller.connect();
    const payload = Uint8Array.from(
      { length: TERMINAL_PROTOCOL_MAX_INPUT_BYTES + 3 },
      (_, index) => index % 256,
    );

    const writing = controller.write({ runnerId: TEST_RUNNER_ID, terminalId }, payload);
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    releaseFirstChunk();
    await writing;

    const decoded = sent.map(decodeTerminalProtocolFrame);
    expect(decoded.map(({ message }) => message.type)).toEqual(["input", "input"]);
    expect(decoded.map(({ payload: chunk }) => chunk.byteLength)).toEqual([
      TERMINAL_PROTOCOL_MAX_INPUT_BYTES,
      3,
    ]);
    expect(Uint8Array.from(decoded.flatMap(({ payload: chunk }) => [...chunk]))).toEqual(payload);
  });

  test("does not disconnect when local frame validation rejects input", async () => {
    const states: TerminalTransportState[] = [];
    let closeCount = 0;
    const bridge: TerminalBridge = {
      connect: async () => ({
        send: async () => undefined,
        close: () => {
          closeCount += 1;
        },
      }),
    };
    const controller = createTerminalTransportController(bridge, (state) => states.push(state));
    await controller.connect();

    await expect(
      controller.write({ runnerId: TEST_RUNNER_ID, terminalId }, new Uint8Array()),
    ).rejects.toThrow("non-empty binary payload");

    expect(states).not.toContain("disconnected");
    expect(closeCount).toBe(0);
    await controller.dispose();
  });

  test("attaches once, preserves consumed sequence when replacing the transport, and detaches the last listener", async () => {
    const sent: Uint8Array[] = [];
    const closeCalls: number[] = [];
    const bridge: TerminalBridge = {
      connect: async (_onFrame, onStateChange) => {
        onStateChange("connected");
        return {
          send: async (frame) => {
            sent.push(frame);
          },
          close: () => {
            closeCalls.push(1);
          },
        };
      },
    };
    const controller = createTerminalTransportController(bridge, () => {});
    await controller.connect();
    const unsubscribeFirst = controller.subscribe(
      { runnerId: TEST_RUNNER_ID, terminalId },
      () => {},
    );
    const unsubscribeSecond = controller.subscribe(
      { runnerId: TEST_RUNNER_ID, terminalId },
      () => {},
    );
    await Promise.resolve();
    const firstFrame = sent[0];
    if (!firstFrame) throw new Error("Expected the initial attach frame.");
    expect(decodeTerminalProtocolFrame(firstFrame).message).toEqual({
      version: TERMINAL_PROTOCOL_VERSION,
      runnerId: TEST_RUNNER_ID,
      type: "attach",
      terminalId,
      lastConsumedSequence: null,
    });
    expect(sent).toHaveLength(1);

    await controller.acknowledge({ runnerId: TEST_RUNNER_ID, terminalId }, 41);
    await controller.connect();
    const reattachFrame = sent.at(-1);
    if (!reattachFrame) throw new Error("Expected the reconnect attach frame.");
    expect(decodeTerminalProtocolFrame(reattachFrame).message).toEqual({
      version: TERMINAL_PROTOCOL_VERSION,
      runnerId: TEST_RUNNER_ID,
      type: "attach",
      terminalId,
      lastConsumedSequence: 41,
    });
    expect(closeCalls).toHaveLength(1);

    unsubscribeFirst();
    const retainedFrame = sent.at(-1);
    if (!retainedFrame) throw new Error("Expected a retained attach frame.");
    expect(decodeTerminalProtocolFrame(retainedFrame).message.type).toBe("attach");
    unsubscribeSecond();
    await Promise.resolve();
    const detachFrame = sent.at(-1);
    if (!detachFrame) throw new Error("Expected the detach frame.");
    expect(decodeTerminalProtocolFrame(detachFrame).message.type).toBe("detach");
  });

  test("automatically reconnects with the last ACK and the latest grid", async () => {
    type Message = ReturnType<typeof decodeTerminalProtocolFrame>["message"];
    const sentByConnection: Message[][] = [];
    const stateListeners: Array<(state: TerminalTransportState) => void> = [];
    const observedStates: TerminalTransportState[] = [];
    const restored = Promise.withResolvers<void>();
    const bridge: TerminalBridge = {
      connect: async (_onFrame, onStateChange) => {
        const sent: Message[] = [];
        sentByConnection.push(sent);
        stateListeners.push(onStateChange);
        onStateChange("connected");
        return {
          send: async (frame) => {
            const { message } = decodeTerminalProtocolFrame(frame);
            sent.push(message);
            if (sent === sentByConnection[1] && message.type === "resize") restored.resolve();
          },
          close: () => undefined,
        };
      },
    };
    const controller = createTerminalTransportController(bridge, (state) => {
      observedStates.push(state);
    });
    try {
      await controller.connect();
      controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, () => undefined);
      await controller.resize({ runnerId: TEST_RUNNER_ID, terminalId }, 80, 24);
      await controller.acknowledge({ runnerId: TEST_RUNNER_ID, terminalId }, 41);

      stateListeners[0]?.("disconnected");
      // The viewport changes size while the socket is down.
      await controller.resize({ runnerId: TEST_RUNNER_ID, terminalId }, 45, 30);
      await restored.promise;

      expect(sentByConnection[0]?.map(({ type }) => type)).toEqual(["attach", "resize", "ack"]);
      expect(sentByConnection[1]).toEqual([
        {
          version: TERMINAL_PROTOCOL_VERSION,
          runnerId: TEST_RUNNER_ID,
          type: "attach",
          terminalId,
          lastConsumedSequence: 41,
        },
        {
          version: TERMINAL_PROTOCOL_VERSION,
          runnerId: TEST_RUNNER_ID,
          type: "resize",
          terminalId,
          columns: 45,
          rows: 30,
        },
      ]);
      expect(observedStates).toEqual(["connected", "disconnected", "connected"]);
    } finally {
      await controller.dispose();
    }
  });

  test("sends the last grid again when a detached terminal attaches again", async () => {
    const sent: string[] = [];
    const bridge: TerminalBridge = {
      connect: async (_onFrame, onStateChange) => {
        onStateChange("connected");
        return {
          send: async (frame) => {
            sent.push(decodeTerminalProtocolFrame(frame).message.type);
          },
          close: () => undefined,
        };
      },
    };
    const controller = createTerminalTransportController(bridge, () => undefined);
    await controller.connect();
    const unsubscribe = controller.subscribe(
      { runnerId: TEST_RUNNER_ID, terminalId },
      () => undefined,
    );
    await controller.resize({ runnerId: TEST_RUNNER_ID, terminalId }, 80, 24);
    unsubscribe();
    controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, () => undefined);
    await controller.write({ runnerId: TEST_RUNNER_ID, terminalId }, new Uint8Array([1]));

    expect(sent).toEqual(["attach", "resize", "detach", "attach", "resize", "input"]);
    await controller.dispose();
  });

  test("drops output of an earlier attachment until the new snapshot arrives", async () => {
    let receive: (frame: Uint8Array) => void = () => undefined;
    const bridge: TerminalBridge = {
      connect: async (onFrame, onStateChange) => {
        receive = onFrame;
        onStateChange("connected");
        return { send: async () => undefined, close: () => undefined };
      },
    };
    const controller = createTerminalTransportController(bridge, () => undefined);
    await controller.connect();
    const output = (sequenceStart: number, sequenceEnd: number) =>
      receive(
        encodeTerminalProtocolFrame({
          message: {
            version: TERMINAL_PROTOCOL_VERSION,
            runnerId: TEST_RUNNER_ID,
            type: "output",
            terminalId,
            sequenceStart,
            sequenceEnd,
            replay: false,
          },
          payload: new Uint8Array(sequenceEnd - sequenceStart),
        }),
      );
    const snapshot = (snapshotSequenceEnd: number) =>
      receive(
        encodeTerminalProtocolFrame({
          message: {
            version: TERMINAL_PROTOCOL_VERSION,
            runnerId: TEST_RUNNER_ID,
            type: "snapshot",
            terminalId,
            earliestRetainedSequence: 0,
            snapshotSequenceEnd,
            lifecycle: "running",
            title: "Shell",
            complete: true,
          },
          payload: new Uint8Array(),
        }),
      );
    controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, () => undefined)();
    const received: string[] = [];
    controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, (message) => {
      received.push(message.type === "output" ? `output:${message.sequenceStart}` : message.type);
    });

    // The host sent this output before it handled the detach.
    output(10, 20);
    snapshot(20);
    output(20, 30);

    expect(received).toEqual(["snapshot", "output:20"]);
    await controller.dispose();
  });

  test("reports an initial connection failure while reconnecting", async () => {
    const failures: string[] = [];
    let connectionCount = 0;
    const reconnected = Promise.withResolvers<void>();
    const bridge: TerminalBridge = {
      connect: async () => {
        connectionCount += 1;
        if (connectionCount === 1) throw new Error("terminal authentication failed");
        reconnected.resolve();
        return {
          send: async () => undefined,
          close: () => undefined,
        };
      },
    };
    const controller = createTerminalTransportController(
      bridge,
      () => undefined,
      (failure) => failures.push(failure.message),
    );

    await expect(controller.connect()).rejects.toThrow("terminal authentication failed");
    await reconnected.promise;

    expect(connectionCount).toBe(2);
    expect(failures).toEqual(["terminal authentication failed"]);
    await controller.dispose();
  });

  test("reconnects quietly when the host connection is lost", async () => {
    const failures: string[] = [];
    let connectionCount = 0;
    const bridge: TerminalBridge = {
      connect: async () => {
        connectionCount += 1;
        if (connectionCount === 1) throw new HostUnreachableError(new Error("Socket refused."));
        return {
          send: async () => undefined,
          close: () => undefined,
        };
      },
    };
    const controller = createTerminalTransportController(
      bridge,
      () => undefined,
      (failure) => failures.push(failure.message),
    );

    await expect(controller.connect()).rejects.toBeInstanceOf(HostUnreachableError);
    await Bun.sleep(10);

    // The connection indicator reports the lost host, so the terminal shows no failure.
    expect(connectionCount).toBe(2);
    expect(failures).toEqual([]);
    await controller.dispose();
  });

  test("invalidates and replaces a connection when an established send rejects", async () => {
    const states: string[] = [];
    const failures: string[] = [];
    let connectionCount = 0;
    const reconnected = Promise.withResolvers<void>();
    const bridge: TerminalBridge = {
      connect: async () => {
        connectionCount += 1;
        const attempt = connectionCount;
        if (attempt === 2) reconnected.resolve();
        return {
          send: async () => {
            if (attempt === 1) throw new Error("socket send failed");
          },
          close: () => undefined,
        };
      },
    };
    const controller = createTerminalTransportController(
      bridge,
      (state) => states.push(state),
      (failure) => failures.push(failure.message),
    );
    await controller.connect();

    await expect(
      controller.write({ runnerId: TEST_RUNNER_ID, terminalId }, new Uint8Array([1])),
    ).rejects.toThrow("socket send failed");
    await reconnected.promise;

    expect(connectionCount).toBe(2);
    expect(states).toContain("disconnected");
    expect(failures).toEqual(["socket send failed"]);
    await expect(
      controller.write({ runnerId: TEST_RUNNER_ID, terminalId }, new Uint8Array([2])),
    ).resolves.toBeUndefined();
    await controller.dispose();
  });

  test("backs off when attachment sends fail repeatedly", async () => {
    let connectionCount = 0;
    const attached: number[] = [];
    const bridge: TerminalBridge = {
      connect: async () => {
        connectionCount += 1;
        const attempt = connectionCount;
        return {
          send: async (frame) => {
            const type = decodeTerminalProtocolFrame(frame).message.type;
            if (type !== "attach") return;
            if (attempt < 3) throw new Error("socket closed");
            attached.push(attempt);
          },
          close: () => undefined,
        };
      },
    };
    const controller = createTerminalTransportController(bridge, () => undefined);
    controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, () => undefined);

    jest.useFakeTimers();
    try {
      await expect(controller.connect()).rejects.toThrow("socket closed");
      // Let the failed socket close and schedule its retry before moving the clock.
      await nextTurn();
      jest.advanceTimersByTime(0);
      await nextTurn();
      expect(connectionCount).toBe(2);

      jest.advanceTimersByTime(249);
      await nextTurn();
      expect(connectionCount).toBe(2);

      jest.advanceTimersByTime(1);
      await nextTurn();
      expect(connectionCount).toBe(3);
      expect(attached).toEqual([3]);
    } finally {
      await controller.dispose();
      jest.useRealTimers();
    }
  });

  test("reconnects when closing the failed connection also fails", async () => {
    const failures: string[] = [];
    let connectionCount = 0;
    const reconnected = Promise.withResolvers<void>();
    const bridge: TerminalBridge = {
      connect: async () => {
        connectionCount += 1;
        const attempt = connectionCount;
        if (attempt === 2) reconnected.resolve();
        return {
          send: async (frame) => {
            const type = decodeTerminalProtocolFrame(frame).message.type;
            if (attempt === 1 && type === "attach") throw new Error("socket closed");
          },
          close: async () => {
            if (attempt === 1) throw new Error("close failed");
          },
        };
      },
    };
    const controller = createTerminalTransportController(
      bridge,
      () => undefined,
      (failure) => failures.push(failure.message),
    );
    controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, () => undefined);

    await expect(controller.connect()).rejects.toThrow("socket closed");
    await reconnected.promise;

    expect(connectionCount).toBe(2);
    expect(failures).toEqual(["socket closed", "close failed"]);
    await controller.dispose();
  });

  test("does not restore a pending connection after it reports disconnection", async () => {
    let resolveFirst = (_connection: TerminalTransportConnection): void => undefined;
    let disconnectFirst = (): void => undefined;
    const staleClosed: number[] = [];
    const activeSent: string[] = [];
    let connectionCount = 0;
    const reconnected = Promise.withResolvers<void>();
    const bridge: TerminalBridge = {
      connect: (_onFrame, onStateChange) => {
        connectionCount += 1;
        if (connectionCount === 1) {
          disconnectFirst = () => onStateChange("disconnected");
          return new Promise((resolve) => {
            resolveFirst = resolve;
          });
        }
        reconnected.resolve();
        return Promise.resolve({
          send: async (frame) => {
            activeSent.push(decodeTerminalProtocolFrame(frame).message.type);
          },
          close: () => undefined,
        });
      },
    };
    const controller = createTerminalTransportController(bridge, () => undefined);
    const connecting = controller.connect();

    await Promise.resolve();
    disconnectFirst();
    resolveFirst({
      send: async () => undefined,
      close: () => {
        staleClosed.push(1);
      },
    });
    await connecting;
    await reconnected.promise;
    await controller.write({ runnerId: TEST_RUNNER_ID, terminalId }, new Uint8Array([1]));

    expect(staleClosed).toHaveLength(1);
    expect(connectionCount).toBe(2);
    expect(activeSent).toEqual(["input"]);
    await controller.dispose();
  });

  test("does not lose a synchronous disconnection reported while connecting", async () => {
    const staleClosed: number[] = [];
    const activeSent: string[] = [];
    let connectionCount = 0;
    const reconnected = Promise.withResolvers<void>();
    const bridge: TerminalBridge = {
      connect: async (_onFrame, onStateChange) => {
        connectionCount += 1;
        if (connectionCount === 1) {
          onStateChange("disconnected");
          return {
            send: async () => undefined,
            close: () => {
              staleClosed.push(1);
            },
          };
        }
        reconnected.resolve();
        return {
          send: async (frame) => {
            activeSent.push(decodeTerminalProtocolFrame(frame).message.type);
          },
          close: () => undefined,
        };
      },
    };
    const controller = createTerminalTransportController(bridge, () => undefined);

    await controller.connect();
    await reconnected.promise;
    await controller.write({ runnerId: TEST_RUNNER_ID, terminalId }, new Uint8Array([1]));

    expect(staleClosed).toHaveLength(1);
    expect(connectionCount).toBe(2);
    expect(activeSent).toEqual(["input"]);
    await controller.dispose();
  });

  test("serializes ACK sends so an earlier consumed sequence cannot arrive after a later one", async () => {
    let releaseFirstAck = (): void => {
      throw new Error("The first ACK was not sent.");
    };
    const firstAckBlocked = new Promise<void>((resolve) => {
      releaseFirstAck = resolve;
    });
    const processedSequences: number[] = [];
    let acknowledgedSequence = 0;
    const bridge: TerminalBridge = {
      connect: async () => ({
        send: async (frame) => {
          const message = decodeTerminalProtocolFrame(frame).message;
          if (message.type !== "ack") return;
          if (message.sequenceEnd === 1) await firstAckBlocked;
          if (message.sequenceEnd < acknowledgedSequence) {
            throw new Error("Terminal ACK is outside the delivered sequence range.");
          }
          acknowledgedSequence = message.sequenceEnd;
          processedSequences.push(message.sequenceEnd);
        },
        close: () => {},
      }),
    };
    const controller = createTerminalTransportController(bridge, () => {});
    await controller.connect();

    const first = controller.acknowledge({ runnerId: TEST_RUNNER_ID, terminalId }, 1);
    const second = controller.acknowledge({ runnerId: TEST_RUNNER_ID, terminalId }, 2);
    await Promise.resolve();
    releaseFirstAck();
    await Promise.all([first, second]);

    expect(processedSequences).toEqual([1, 2]);
  });

  test("does not send ACKs for replay sequences that were already consumed", async () => {
    const processedSequences: number[] = [];
    let acknowledgedSequence = 0;
    const bridge: TerminalBridge = {
      connect: async () => ({
        send: async (frame) => {
          const message = decodeTerminalProtocolFrame(frame).message;
          if (message.type !== "ack") return;
          if (message.sequenceEnd < acknowledgedSequence) {
            throw new Error("Terminal ACK is outside the delivered sequence range.");
          }
          acknowledgedSequence = message.sequenceEnd;
          processedSequences.push(message.sequenceEnd);
        },
        close: () => {},
      }),
    };
    const controller = createTerminalTransportController(bridge, () => {});
    await controller.connect();

    for (const sequenceEnd of [179, 285, 388, 812, 827]) {
      await controller.acknowledge({ runnerId: TEST_RUNNER_ID, terminalId }, sequenceEnd);
    }
    for (const sequenceEnd of [179, 285, 388, 812, 827]) {
      await controller.acknowledge({ runnerId: TEST_RUNNER_ID, terminalId }, sequenceEnd);
    }

    expect(processedSequences).toEqual([179, 285, 388, 812, 827]);
  });

  test("keeps detach and reattach behind an in-flight ACK for the same terminal", async () => {
    let releaseAck = (): void => {
      throw new Error("The ACK was not sent.");
    };
    const ackBlocked = new Promise<void>((resolve) => {
      releaseAck = resolve;
    });
    let attachCount = 0;
    type AttachmentState = { acknowledged: number; delivered: number };
    let attachment: AttachmentState | null = null;
    const operations: string[] = [];
    const bridge: TerminalBridge = {
      connect: async () => ({
        send: async (frame) => {
          const message = decodeTerminalProtocolFrame(frame).message;
          if (message.type === "attach") {
            operations.push("attach");
            attachCount += 1;
            attachment = { acknowledged: 0, delivered: attachCount === 1 ? 1 : 0 };
            return;
          }
          if (message.type === "detach") {
            operations.push("detach");
            attachment = null;
            return;
          }
          if (message.type !== "ack") return;
          operations.push("ack:start");
          await ackBlocked;
          if (
            !attachment ||
            message.sequenceEnd < attachment.acknowledged ||
            message.sequenceEnd > attachment.delivered
          ) {
            throw new Error("Terminal ACK is outside the delivered sequence range.");
          }
          attachment.acknowledged = message.sequenceEnd;
          operations.push("ack:complete");
        },
        close: () => {},
      }),
    };
    const controller = createTerminalTransportController(bridge, () => {});
    await controller.connect();
    const unsubscribe = controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, () => {});
    await Promise.resolve();
    await Promise.resolve();

    const acknowledging = controller.acknowledge({ runnerId: TEST_RUNNER_ID, terminalId }, 1);
    await Promise.resolve();
    controller.releaseEmulator({ runnerId: TEST_RUNNER_ID, terminalId });
    unsubscribe();
    controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, () => {});
    await Promise.resolve();
    await Promise.resolve();
    releaseAck();

    await expect(acknowledging).resolves.toBeUndefined();
    await Promise.resolve();
    expect(operations).toEqual(["attach", "ack:start", "ack:complete", "detach", "attach"]);
  });

  test("preempts pending attachment work and skips detach when the host terminal is closing", async () => {
    let releaseAck = (): void => {
      throw new Error("The ACK was not sent.");
    };
    const ackBlocked = new Promise<void>((resolve) => {
      releaseAck = resolve;
    });
    let markAckStarted = (): void => {
      throw new Error("The ACK start signal was not initialized.");
    };
    const ackStarted = new Promise<void>((resolve) => {
      markAckStarted = resolve;
    });
    const operations: string[] = [];
    const bridge: TerminalBridge = {
      connect: async () => ({
        send: async (frame) => {
          const message = decodeTerminalProtocolFrame(frame).message;
          if (message.type === "ack") {
            operations.push("ack:start");
            markAckStarted();
            await ackBlocked;
            operations.push("ack:complete");
            return;
          }
          operations.push(message.type);
        },
        close: () => {},
      }),
    };
    const controller = createTerminalTransportController(bridge, () => {});
    await controller.connect();
    const unsubscribe = controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, () => {});
    await Promise.resolve();

    const acknowledging = controller.acknowledge({ runnerId: TEST_RUNNER_ID, terminalId }, 1);
    await ackStarted;
    const resizing = controller.resize({ runnerId: TEST_RUNNER_ID, terminalId }, 120, 40);
    const writing = controller.write({ runnerId: TEST_RUNNER_ID, terminalId }, new Uint8Array([1]));
    const closing = controller.closeTerminal({ runnerId: TEST_RUNNER_ID, terminalId }, async () => {
      operations.push("close");
      return { closed: true };
    });
    await Promise.resolve();
    expect(operations).toEqual(["attach", "ack:start", "close"]);

    unsubscribe();
    await Promise.resolve();
    expect(operations).toEqual(["attach", "ack:start", "close"]);

    releaseAck();
    await Promise.all([acknowledging, resizing, writing, closing]);

    expect(operations).toEqual(["attach", "ack:start", "close", "ack:complete"]);
  });

  test("keeps queued attachment work when close requires confirmation", async () => {
    let releaseAck = (): void => {
      throw new Error("The ACK was not sent.");
    };
    const ackBlocked = new Promise<void>((resolve) => {
      releaseAck = resolve;
    });
    let markAckStarted = (): void => {
      throw new Error("The ACK start signal was not initialized.");
    };
    const ackStarted = new Promise<void>((resolve) => {
      markAckStarted = resolve;
    });
    const operations: string[] = [];
    const bridge: TerminalBridge = {
      connect: async () => ({
        send: async (frame) => {
          const message = decodeTerminalProtocolFrame(frame).message;
          if (message.type === "ack") {
            operations.push("ack:start");
            markAckStarted();
            await ackBlocked;
            operations.push("ack:complete");
            return;
          }
          operations.push(message.type);
        },
        close: () => {},
      }),
    };
    const controller = createTerminalTransportController(bridge, () => {});
    await controller.connect();
    const unsubscribe = controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, () => {});
    await Promise.resolve();

    const acknowledging = controller.acknowledge({ runnerId: TEST_RUNNER_ID, terminalId }, 1);
    await ackStarted;
    const resizing = controller.resize({ runnerId: TEST_RUNNER_ID, terminalId }, 120, 40);
    const writing = controller.write({ runnerId: TEST_RUNNER_ID, terminalId }, new Uint8Array([1]));
    const closing = controller.closeTerminal({ runnerId: TEST_RUNNER_ID, terminalId }, async () => {
      operations.push("close");
      return { closed: false };
    });
    await expect(closing).resolves.toEqual({ closed: false });
    expect(operations).toEqual(["attach", "ack:start", "close"]);

    releaseAck();
    await Promise.all([acknowledging, resizing, writing]);
    unsubscribe();
    await Promise.resolve();

    expect(operations).toEqual([
      "attach",
      "ack:start",
      "close",
      "ack:complete",
      "resize",
      "input",
      "detach",
    ]);
  });

  test("detaches after an unmounted terminal close requires confirmation", async () => {
    let resolveClose = (_result: { closed: false; confirmationRequired: true }): void => {
      throw new Error("Terminal close was not started.");
    };
    const closeResult = new Promise<{ closed: false; confirmationRequired: true }>((resolve) => {
      resolveClose = resolve;
    });
    const operations: string[] = [];
    const bridge: TerminalBridge = {
      connect: async () => ({
        send: async (frame) => {
          operations.push(decodeTerminalProtocolFrame(frame).message.type);
        },
        close: () => undefined,
      }),
    };
    const controller = createTerminalTransportController(bridge, () => undefined);
    await controller.connect();
    const unsubscribe = controller.subscribe(
      { runnerId: TEST_RUNNER_ID, terminalId },
      () => undefined,
    );
    await Promise.resolve();

    const closing = controller.closeTerminal({ runnerId: TEST_RUNNER_ID, terminalId }, async () => {
      operations.push("close");
      return closeResult;
    });
    unsubscribe();
    await Promise.resolve();
    expect(operations).toEqual(["attach", "close"]);

    resolveClose({ closed: false, confirmationRequired: true });
    await expect(closing).resolves.toEqual({ closed: false, confirmationRequired: true });
    await Promise.resolve();

    expect(operations).toEqual(["attach", "close", "detach"]);
  });

  test("routes binary output and reports client-directed frames as transport failures", async () => {
    let receive = (_frame: Uint8Array): void => {
      throw new Error("Terminal bridge did not connect.");
    };
    const bridge: TerminalBridge = {
      connect: async (onFrame) => {
        receive = onFrame;
        return { send: async () => {}, close: () => {} };
      },
    };
    const failures: TerminalFailure[] = [];
    const states: string[] = [];
    const controller = createTerminalTransportController(
      bridge,
      (state) => states.push(state),
      (failure) => failures.push(failure),
    );
    await controller.connect();
    const emitFrame = receive;
    const outputs: number[][] = [];
    controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, (message, payload) => {
      if (message.type === "output") outputs.push([...payload]);
    });
    // The host sends the snapshot of an attachment before its output.
    emitFrame(
      encodeTerminalProtocolFrame({
        message: {
          version: TERMINAL_PROTOCOL_VERSION,
          runnerId: TEST_RUNNER_ID,
          type: "snapshot",
          terminalId,
          earliestRetainedSequence: 0,
          snapshotSequenceEnd: 0,
          lifecycle: "running",
          title: "Shell",
          complete: true,
        },
        payload: new Uint8Array(),
      }),
    );
    emitFrame(
      encodeTerminalProtocolFrame({
        message: {
          version: TERMINAL_PROTOCOL_VERSION,
          runnerId: TEST_RUNNER_ID,
          type: "output",
          terminalId,
          sequenceStart: 0,
          sequenceEnd: 2,
          replay: false,
        },
        payload: new Uint8Array([0, 255]),
      }),
    );
    expect(outputs).toEqual([[0, 255]]);
    emitFrame(
      encodeTerminalProtocolFrame({
        message: {
          version: TERMINAL_PROTOCOL_VERSION,
          runnerId: TEST_RUNNER_ID,
          type: "input",
          terminalId,
        },
        payload: new Uint8Array([1]),
      }),
    );
    expect(failures).toMatchObject([
      { code: "protocol_error", message: expect.stringContaining("client-directed") },
    ]);
    expect(states).toContain("disconnected");
    await controller.dispose();
  });

  test("reports connection-global protocol errors instead of dropping them", async () => {
    let receive = (_frame: Uint8Array): void => {
      throw new Error("Terminal bridge did not connect.");
    };
    const states: string[] = [];
    const failures: string[] = [];
    const bridge: TerminalBridge = {
      connect: async (onFrame) => {
        receive = onFrame;
        return { send: async () => {}, close: () => {} };
      },
    };
    const controller = createTerminalTransportController(
      bridge,
      (state) => states.push(state),
      (failure) => failures.push(failure.message),
    );
    await controller.connect();

    receive(
      encodeTerminalProtocolFrame({
        message: {
          version: TERMINAL_PROTOCOL_VERSION,
          type: "protocol_error",
          failure: { code: "protocol_error", message: "Connection protocol failed." },
        },
        payload: new Uint8Array(),
      }),
    );

    expect(failures).toEqual(["Connection protocol failed."]);
    expect(states).toContain("disconnected");
  });

  test("delivers a terminal-scoped stale attach failure to its subscriber", async () => {
    let receive = (_frame: Uint8Array): void => {
      throw new Error("Terminal bridge did not connect.");
    };
    const bridge: TerminalBridge = {
      connect: async (onFrame) => {
        receive = onFrame;
        return {
          send: async (frame) => {
            const message = decodeTerminalProtocolFrame(frame).message;
            if (message.type !== "attach") return;
            receive(
              encodeTerminalProtocolFrame({
                message: {
                  version: TERMINAL_PROTOCOL_VERSION,
                  runnerId: TEST_RUNNER_ID,
                  type: "protocol_error",
                  terminalId: message.terminalId,
                  failure: {
                    code: "terminal_forgotten",
                    message: "Terminal ended when the host restarted.",
                    terminalId: message.terminalId,
                  },
                },
                payload: new Uint8Array(),
              }),
            );
          },
          close: () => {},
        };
      },
    };
    const controller = createTerminalTransportController(bridge, () => {});
    const failures: string[] = [];
    await controller.connect();

    controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, (message) => {
      if (message.type === "protocol_error") failures.push(message.failure.code);
    });
    await Promise.resolve();

    expect(failures).toEqual(["terminal_forgotten"]);
  });

  test("reattaches from the beginning without the old grid when the terminal emulator is replaced", async () => {
    const sent: Uint8Array[] = [];
    const bridge: TerminalBridge = {
      connect: async () => ({
        send: async (frame) => {
          sent.push(frame);
        },
        close: () => {},
      }),
    };
    const controller = createTerminalTransportController(bridge, () => {});
    await controller.connect();
    const unsubscribe = controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, () => {});
    await controller.resize({ runnerId: TEST_RUNNER_ID, terminalId }, 80, 24);
    await controller.acknowledge({ runnerId: TEST_RUNNER_ID, terminalId }, 41);

    controller.releaseEmulator({ runnerId: TEST_RUNNER_ID, terminalId });
    unsubscribe();
    controller.subscribe({ runnerId: TEST_RUNNER_ID, terminalId }, () => {});
    await controller.write({ runnerId: TEST_RUNNER_ID, terminalId }, new Uint8Array([1]));

    const messages = sent.map((frame) => decodeTerminalProtocolFrame(frame).message);
    expect(messages.map(({ type }) => type)).toEqual([
      "attach",
      "resize",
      "ack",
      "detach",
      "attach",
      "input",
    ]);
    expect(messages[4]).toEqual({
      version: TERMINAL_PROTOCOL_VERSION,
      runnerId: TEST_RUNNER_ID,
      type: "attach",
      terminalId,
      lastConsumedSequence: null,
    });
    await controller.dispose();
  });
});
