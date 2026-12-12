import { expect } from "bun:test";
import {
  decodeTerminalProtocolFrame,
  encodeTerminalListSummary,
  encodeTerminalProtocolFrame,
  TERMINAL_PROTOCOL_VERSION,
  type TerminalCreateResponse,
  type TerminalListMessage,
  type TerminalSummary,
} from "@openducktor/contracts";
import { waitFor } from "@testing-library/react";
import type { TerminalBridge } from "../terminals/terminal-bridge";
import { TEST_RUNNER_ID } from "./runner-fixture";

type TerminalBridgeFake = {
  terminalBridge: TerminalBridge;
  /** The frames that the client sent, in order. */
  sentFrames: Uint8Array[];
  /** The callbacks of the first connection, when the client connects. */
  connected: Promise<Parameters<TerminalBridge["connect"]>>;
};

/** A terminal transport that connects at once and records the frames that the client sends. */
export const createTerminalBridgeFake = (): TerminalBridgeFake => {
  const connected = Promise.withResolvers<Parameters<TerminalBridge["connect"]>>();
  const sentFrames: Uint8Array[] = [];
  return {
    sentFrames,
    connected: connected.promise,
    terminalBridge: {
      connect: async (onFrame, onStateChange, onFailure) => {
        connected.resolve([onFrame, onStateChange, onFailure]);
        onStateChange("connected");
        return {
          send: async (frame) => {
            sentFrames.push(frame);
          },
          close: () => undefined,
        };
      },
    },
  };
};

/** Waits for the list subscription of the client, and sends list frames to it as the host. */
export const observeTerminalList = async ({
  sentFrames,
  connected,
}: Pick<TerminalBridgeFake, "sentFrames" | "connected">) => {
  await waitFor(
    () =>
      expect(sentFrames.map((frame) => decodeTerminalProtocolFrame(frame).message.type)).toContain(
        "observe_list",
      ),
    { timeout: 500 },
  );
  const request = sentFrames
    .map((frame) => decodeTerminalProtocolFrame(frame).message)
    .find((message) => message.type === "observe_list");
  if (request?.type !== "observe_list") throw new Error("The terminal list did not subscribe.");
  const { subscriptionId } = request;
  const [onFrame] = await connected;
  const emit = (message: TerminalListMessage, summary?: TerminalSummary) =>
    onFrame(
      encodeTerminalProtocolFrame({
        message,
        payload: summary ? encodeTerminalListSummary(summary) : new Uint8Array(),
      }),
    );
  return {
    subscriptionId,
    emit,
    /** Sends a list snapshot with no terminals at revision 1. */
    emitEmptySnapshot: (hostInstanceId: string) => {
      emit({
        version: TERMINAL_PROTOCOL_VERSION,
        type: "list_snapshot_start",
        subscriptionId,
        hostInstanceId,
        revision: 1,
      });
      emit({ version: TERMINAL_PROTOCOL_VERSION, type: "list_snapshot_end", subscriptionId });
    },
  };
};

/** The host reply to a terminal start of `summary`. */
export const terminalCreation = (
  summary: TerminalSummary,
  terminals = [summary],
  revision = 2,
): TerminalCreateResponse => ({
  ref: { runnerId: TEST_RUNNER_ID, terminalId: summary.terminalId },
  summary,
  list: { hostInstanceId: "host-1", revision, terminals },
});
