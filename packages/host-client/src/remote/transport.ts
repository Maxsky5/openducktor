import { type RemoteFailure, remoteFailureText } from "@openducktor/contracts";
export type RemoteHttpResponse = {
  status: number;
  headers: Readonly<Record<string, string>>;
  body: AsyncIterable<Uint8Array>;
};
export type RemoteSocketConnection = { send(frame: Uint8Array): Promise<void>; close(): void };
export interface RemoteTransport {
  request(
    method: "GET" | "POST" | "DELETE",
    url: string,
    headers: Readonly<Record<string, string>>,
    signal: AbortSignal,
    body?: string,
  ): Promise<RemoteHttpResponse>;
  /** Opens a binary WebSocket on the negotiated connection. The host must select `protocol`. */
  openSocket(
    url: string,
    protocol: string,
    headers: Readonly<Record<string, string>>,
    signal: AbortSignal,
    onFrame: (frame: Uint8Array) => void,
    onClose: (failure?: RemoteFailure) => void,
  ): Promise<RemoteSocketConnection>;
}
export class RemoteConnectionError extends Error {
  constructor(readonly failure: RemoteFailure) {
    super(remoteFailureText(failure));
    this.name = "RemoteConnectionError";
  }
}
/** The host refused a request before running it. */
export class RemoteRefusalError extends RemoteConnectionError {}

/** This client refused a reply that is larger than its limit. The connection is sound. */
export class RemoteReplyTooLargeError extends RemoteConnectionError {
  constructor(limit: number) {
    super({
      code: "consumer_overflow",
      message: `The host reply is larger than ${Math.round(limit / (1024 * 1024))} MiB, the limit of this app.`,
      nextAction: "Open this item on the host computer.",
    });
    this.name = "RemoteReplyTooLargeError";
  }
}
export const remoteError = (
  code: RemoteFailure["code"],
  message: string,
  nextAction: string,
): RemoteConnectionError => new RemoteConnectionError({ code, message, nextAction });
/** Host data of a newer build that this app cannot read. Only an app update helps. */
export const newerHostError = (message: string): RemoteConnectionError =>
  remoteError("invalid_protocol", message, "Update OpenDucktor on this device.");
/** Waits for `operation`, or rejects with the abort reason when `signal` aborts first. */
export const waitWithAbort = <T>(operation: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
/** The parts of `body` until `signal` aborts. */
export async function* abortableBody(
  body: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const iterator = body[Symbol.asyncIterator]();
  try {
    while (true) {
      signal.throwIfAborted();
      const result = await waitWithAbort(iterator.next(), signal);
      if (result.done) return;
      yield result.value;
    }
  } finally {
    void iterator.return?.().catch(() => {});
  }
}
export const readBytes = async (
  response: RemoteHttpResponse,
  signal: AbortSignal,
  limit = 32 * 1024 * 1024,
): Promise<Uint8Array<ArrayBuffer>> => {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of abortableBody(response.body, signal)) {
    signal.throwIfAborted();
    size += part.length;
    if (size > limit) throw new RemoteReplyTooLargeError(limit);
    parts.push(part);
  }
  signal.throwIfAborted();
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
};
