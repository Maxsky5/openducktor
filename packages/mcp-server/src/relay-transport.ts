import type { Duplex } from "node:stream";
import { deserializeMessage, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CancelledNotificationSchema,
  type JSONRPCMessage,
  type JSONRPCRequest,
  type RequestId,
} from "@modelcontextprotocol/sdk/types.js";
import { MAX_MCP_MESSAGE_BYTES } from "./connect-server";
import { nextTurn } from "./next-turn";
import { toErrorMessage } from "./tool-results";

/**
 * The relay sends this byte when its input ended. JSON text cannot contain it. The server sends it
 * back when it still works and can be silent for some time, so the relay does not take it for a
 * host that stands still.
 */
const END_OF_INPUT = 0x04;
const STILL_WORKING = Buffer.of(END_OF_INPUT);
const LINE_FEED = 0x0a;
/** Runtimes have far fewer calls open at once. A later call waits until another one ends. */
const MAX_OPEN_CALLS = 100;
/** The limit for the calls that wait plus the answers that the relay did not read. */
const MAX_WAITING_BYTES = MAX_MCP_MESSAGE_BYTES;

type WaitingCall = { readonly message: JSONRPCRequest; readonly bytes: number };

/**
 * The stdio transport of a server that runs in the host, on the connection of a relay. The server
 * ends with the connection. After the end of the input, it answers its open calls, and then it ends
 * the connection, as a server process does.
 *
 * One connection cannot fill the memory or hold the event loop of the host. The transport handles
 * one message in each turn. It starts no tool call while too many are open or the relay does not
 * read the answers. It handles all other messages at once, so a cancel or the end of the input
 * never waits for a call. It stops to read only at the limit for the bytes that wait.
 */
export class RelayTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  readonly #socket: Duplex;
  readonly #started = Promise.withResolvers<void>();
  readonly #openRequests = new Set<RequestId>();
  #openWork = 0;
  #inputEnded = false;
  #closed = false;
  #lastSend: Promise<void> = Promise.resolve();
  #waitingCalls: WaitingCall[] = [];
  #waitingBytes = 0;
  #changed = Promise.withResolvers<void>();

  /** Reads the connection from now on, so it sees the end of a relay that dies during the start. */
  constructor(socket: Duplex) {
    this.#socket = socket;
    socket.on("drain", () => this.#stateChanged());
    socket.once("close", () => void this.close());
    void this.#read();
    void this.#startWaitingCalls();
  }

  async start(): Promise<void> {
    if (this.#closed) throw new Error("The process of this MCP server is gone.");
    this.#started.resolve();
  }

  /** Sends one message in each turn, because the text of an answer can have tens of megabytes. */
  async send(message: JSONRPCMessage): Promise<void> {
    const previous = this.#lastSend;
    const sent = Promise.withResolvers<void>();
    this.#lastSend = sent.promise;
    try {
      await previous;
      await nextTurn();
      if (!this.#closed) this.#socket.write(serializeMessage(message));
    } finally {
      sent.resolve();
      if (!("method" in message) && message.id !== undefined) this.#openRequests.delete(message.id);
      this.#stateChanged();
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#socket.destroy();
    this.#started.resolve();
    this.#stateChanged();
    this.onclose?.();
  }

  /** Counts work that can outlive its request, because a cancelled call gets no answer. */
  async track<Result>(work: () => Promise<Result>): Promise<Result> {
    this.#openWork += 1;
    try {
      return await work();
    } finally {
      this.#openWork -= 1;
      this.#stateChanged();
    }
  }

  async #read(): Promise<void> {
    try {
      let held: Buffer[] = [];
      let heldBytes = 0;
      for await (const chunk of this.#socket) {
        await this.#started.promise;
        let rest: Buffer = chunk;
        for (let end = rest.indexOf(LINE_FEED); end >= 0; end = rest.indexOf(LINE_FEED)) {
          const bytes = heldBytes + end;
          if (bytes > MAX_MCP_MESSAGE_BYTES) return;
          const line = Buffer.concat([...held, rest.subarray(0, end)]).toString("utf8");
          held = [];
          heldBytes = 0;
          rest = rest.subarray(end + 1);
          await this.#untilRoomForMore();
          await nextTurn();
          if (this.#closed) return;
          this.#receive(line, bytes);
        }
        if (rest.at(-1) === END_OF_INPUT) {
          this.#endInput();
          rest = rest.subarray(0, -1);
        }
        held.push(rest);
        heldBytes += rest.length;
        if (heldBytes > MAX_MCP_MESSAGE_BYTES) return;
      }
    } catch {
      // The relay reset the connection. This is one of the ways in which its process ends.
    } finally {
      await this.close();
    }
  }

  /** Real backpressure: without it, a client could fill the memory of the host. */
  async #untilRoomForMore(): Promise<void> {
    if (!this.#isFull) return;
    this.#socket.write(STILL_WORKING);
    while (this.#isFull && !this.#closed) await this.#changed.promise;
  }

  get #isFull(): boolean {
    return this.#waitingBytes + this.#socket.writableLength > MAX_WAITING_BYTES;
  }

  get #canStartCall(): boolean {
    return (
      this.#openRequests.size < MAX_OPEN_CALLS &&
      this.#openWork < MAX_OPEN_CALLS &&
      !this.#socket.writableNeedDrain
    );
  }

  async #startWaitingCalls(): Promise<void> {
    while (!this.#closed) {
      while (!this.#closed && (this.#waitingCalls.length === 0 || !this.#canStartCall))
        await this.#changed.promise;
      await nextTurn();
      if (this.#closed || !this.#canStartCall) continue;
      const call = this.#waitingCalls.shift();
      if (!call) continue;
      this.#waitingBytes -= call.bytes;
      this.#deliver(call.message);
      this.#stateChanged();
    }
  }

  #receive(line: string, bytes: number): void {
    const message = this.#parse(line);
    if (!message) return;
    const isCall = "method" in message && "id" in message && message.method === "tools/call";
    if (isCall && (this.#waitingCalls.length > 0 || !this.#canStartCall)) {
      this.#waitingCalls.push({ message, bytes });
      this.#waitingBytes += bytes;
      this.#stateChanged();
      return;
    }
    this.#deliver(message);
  }

  #parse(line: string): JSONRPCMessage | undefined {
    try {
      return deserializeMessage(line.replace(/\r$/, ""));
    } catch (cause) {
      this.onerror?.(new Error(toErrorMessage(cause), { cause }));
      return undefined;
    }
  }

  #deliver(message: JSONRPCMessage): void {
    if ("method" in message && "id" in message) this.#openRequests.add(message.id);
    try {
      this.onmessage?.(message);
    } catch (cause) {
      this.onerror?.(new Error(toErrorMessage(cause), { cause }));
    }
    const cancelled = CancelledNotificationSchema.safeParse(message);
    if (cancelled.success && cancelled.data.params.requestId !== undefined)
      this.#cancel(cancelled.data.params.requestId);
  }

  /** The server sends no answer to a cancelled request. A call that still waits never starts. */
  #cancel(id: RequestId): void {
    this.#openRequests.delete(id);
    this.#waitingCalls = this.#waitingCalls.filter((call) => {
      if (call.message.id !== id) return true;
      this.#waitingBytes -= call.bytes;
      return false;
    });
    this.#stateChanged();
  }

  #endInput(): void {
    this.#inputEnded = true;
    this.#stateChanged();
    if (!this.#socket.writableEnded) this.#socket.write(STILL_WORKING);
  }

  /** Wakes the two loops above, and ends the connection after the last answer. */
  #stateChanged(): void {
    this.#changed.resolve();
    this.#changed = Promise.withResolvers<void>();
    const isDone =
      this.#inputEnded &&
      this.#waitingCalls.length === 0 &&
      this.#openRequests.size === 0 &&
      this.#openWork === 0;
    if (isDone) this.#socket.end(() => this.#socket.destroy());
  }
}
