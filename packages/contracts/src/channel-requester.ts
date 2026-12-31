import {
  encodeHostChannelFrame,
  type HostChannelError,
  type HostChannelReplyMessage,
} from "./host-channel-schemas";
import { remoteFailureText } from "./remote-host-schemas";
import type { JSONType } from "zod";

/** The other end answered a request without a result. */
export class HostChannelRequestError extends Error {
  constructor(readonly error: HostChannelError) {
    super(hostChannelErrorMessage(error));
    this.name = "HostChannelRequestError";
  }
}

/** The other end sent a frame that this end cannot read. The channel cannot continue. */
export class HostChannelProtocolError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "HostChannelProtocolError";
  }
}

const hostChannelErrorMessage = (error: HostChannelError): string => {
  switch (error.kind) {
    case "host":
      return error.response.message ?? error.response.error ?? "Host command failed.";
    case "refused":
      return remoteFailureText(error.failure);
    case "reply_too_large":
      return `The host reply is larger than ${Math.round(error.limitBytes / (1024 * 1024))} MiB.`;
  }
};

// A decode call without `stream` keeps no state, so one decoder serves every body.
const bodyDecoder = new TextDecoder("utf-8", { fatal: true });

/** Decodes the UTF-8 text of a frame body. */
export const decodeChannelBody = (body: Uint8Array): string => {
  try {
    return bodyDecoder.decode(body);
  } catch (cause) {
    throw new HostChannelProtocolError("The host channel sent invalid UTF-8.", { cause });
  }
};

/** Parses the JSON text of a frame. `what` names the part of the frame for the error. */
export const parseChannelJson = (text: string, what: string): JSONType => {
  try {
    const value: JSONType = JSON.parse(text);
    return value;
  } catch (cause) {
    throw new HostChannelProtocolError(`The host channel sent an invalid ${what}.`, { cause });
  }
};

/** Joins the parts of a large result and its last part. */
const joinParts = (parts: Uint8Array[], last: Uint8Array): Uint8Array => {
  if (parts.length === 0) return last;
  const joined = new Uint8Array(
    parts.reduce((bytes, part) => bytes + part.byteLength, last.byteLength),
  );
  let offset = 0;
  for (const part of [...parts, last]) {
    joined.set(part, offset);
    offset += part.byteLength;
  }
  return joined;
};

type ChannelRequestOptions = {
  onRequestId?: (id: number) => void;
  /** An abort drops the request at once and sends a cancel. The other end may still run it. */
  signal?: AbortSignal | undefined;
  /** Runs in the turn of the result, before any later frame. A throw fails the request. */
  onResult?: ((value: JSONType) => void) | undefined;
  /** Gets each event of the request, before its result. A throw fails the request. */
  onEvent?: ((event: JSONType) => void) | undefined;
};

/**
 * The requester part of a host channel or of a runner link: it numbers the requests, joins the
 * parts of a large result, delivers the events of a request, and sends a cancel on abort. It is
 * the counterpart of the responder of the other end.
 */
export type ChannelRequester<Request> = {
  /**
   * Sends one request and resolves with its result. Rejects with `HostChannelRequestError` when
   * the other end answers without a result, with the close cause when the channel ends first, and
   * with the signal reason on abort.
   */
  request(request: Request, options?: ChannelRequestOptions): Promise<JSONType>;
  /**
   * Reads one answer of a request. Throws `HostChannelProtocolError` for an answer that it cannot
   * read, which also fails its request.
   */
  receiveReply(message: HostChannelReplyMessage, body: Uint8Array | null): void;
  hasPartialResult(): boolean;
  /** Reads one event of a running request. Throws `HostChannelProtocolError` for a bad body. */
  receiveEvent(id: number, body: Uint8Array | null): void;
  /** Fails one pending request with `cause`. */
  reject(id: number, cause: Error): void;
  /** Rejects all pending requests with `cause`. Later requests reject with it too. */
  close(cause: unknown): void;
};

type Pending = {
  resolve(value: JSONType): void;
  reject(cause: unknown): void;
  onResult: ((value: JSONType) => void) | undefined;
  onEvent: ((event: JSONType) => void) | undefined;
  /** The `result_part` bodies of a large result, in arrival order. */
  parts: Uint8Array[];
};

export const createChannelRequester = <Request extends { readonly method: string }>({
  send,
  onRequest,
}: {
  /** Sends one frame. A throw fails the request of the frame. */
  send(frame: Uint8Array): void;
  /** Tracks the encoded frame until the request ends, including cancellation and close. */
  onRequest?: ((request: Request, bytes: number) => (() => void) | undefined) | undefined;
}): ChannelRequester<Request> => {
  let nextId = 0;
  let closedBy: { cause: unknown } | null = null;
  const pending = new Map<number, Pending>();

  /** Drops a request that this end no longer reads. The other end stops it, when it can. */
  const cancel = (id: number): void => {
    try {
      send(encodeHostChannelFrame({ type: "cancel", id }));
    } catch {
      // A closed channel already ended the request on the other end.
    }
  };

  const rejectPending = (id: number, cause: unknown): void => {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    entry.reject(cause);
  };

  return {
    hasPartialResult() {
      for (const entry of pending.values()) if (entry.parts.length) return true;
      return false;
    },
    request: (request, options = {}) =>
      new Promise((resolve, reject) => {
        const { signal } = options;
        if (closedBy) {
          reject(closedBy.cause);
          return;
        }
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        const id = nextId++;
        let finish: (() => void) | undefined;
        const abort = () => {
          if (!pending.delete(id)) return;
          finish?.();
          reject(signal?.reason);
          cancel(id);
        };
        const settle = () => {
          signal?.removeEventListener("abort", abort);
          finish?.();
        };
        const entry: Pending = {
          resolve: (value) => {
            settle();
            resolve(value);
          },
          reject: (cause) => {
            settle();
            reject(cause);
          },
          onResult: options.onResult,
          onEvent: options.onEvent,
          parts: [],
        };
        pending.set(id, entry);
        signal?.addEventListener("abort", abort, { once: true });
        try {
          options.onRequestId?.(id);
          const frame = encodeHostChannelFrame({ type: "request", id, ...request });
          finish = onRequest?.(request, frame.byteLength);
          send(frame);
        } catch (cause) {
          pending.delete(id);
          entry.reject(cause);
        }
      }),
    receiveReply: (message, body) => {
      switch (message.type) {
        case "result": {
          const entry = pending.get(message.id);
          if (!entry) return;
          pending.delete(message.id);
          let value: JSONType;
          try {
            value =
              body === null
                ? null
                : parseChannelJson(decodeChannelBody(joinParts(entry.parts, body)), "result");
            entry.onResult?.(value);
          } catch (cause) {
            // The request fails with the frame, and the caller ends the channel.
            entry.reject(cause);
            throw cause;
          }
          entry.resolve(value);
          return;
        }
        case "result_part":
          if (body === null)
            throw new HostChannelProtocolError(
              "The host channel sent a result part without a body.",
            );
          // A cancelled request has no entry, so its later parts drop.
          pending.get(message.id)?.parts.push(body);
          return;
        case "error":
          rejectPending(message.id, new HostChannelRequestError(message.error));
      }
    },
    receiveEvent: (id, body) => {
      const entry = pending.get(id);
      // A cancelled request, or a request without an event reader, drops its events.
      if (!entry?.onEvent) return;
      if (body === null)
        throw new HostChannelProtocolError("The host channel sent an event without a body.");
      const event = parseChannelJson(decodeChannelBody(body), "event");
      try {
        entry.onEvent(event);
      } catch (cause) {
        rejectPending(id, cause);
        cancel(id);
      }
    },
    reject: rejectPending,
    close: (cause) => {
      if (closedBy) return;
      closedBy = { cause };
      const entries = [...pending.values()];
      pending.clear();
      for (const entry of entries) entry.reject(cause);
    },
  };
};
