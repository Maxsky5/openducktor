import { STATUS_CODES } from "node:http";
import { Readable } from "node:stream";
import { type BridgeResponse, nextTurn } from "@openducktor/mcp-server";
import type { BridgeRequest, BridgeResponder } from "./mcp-host-bridge-request-handler";

const toBridgeRequest = (url: string, init: RequestInit): BridgeRequest =>
  Object.assign(Readable.from([Buffer.from(String(init.body))], { objectMode: false }), {
    headers: Object.fromEntries(new Headers(init.headers)),
    method: init.method,
    url: new URL(url).pathname,
  });

/**
 * The `fetch` of an MCP server that runs in the host. It gives each request to the bridge without
 * the network, so no proxy setting of the host process can redirect it. The bridge checks the token
 * and the body limit as for each other request. A result can have tens of megabytes, so each step
 * with the whole text gets its own turn of the event loop.
 */
export const createBridgeFetch =
  (respond: BridgeResponder, connectionClosed: AbortSignal) =>
  async (url: string, init: RequestInit): Promise<BridgeResponse> => {
    const stopped = Promise.withResolvers<never>();
    // A stop outside of the race below rejects this promise too. Without a handler, that ends the host.
    stopped.promise.catch(() => undefined);
    const abandoned = new AbortController();
    const stopFor = (signal: AbortSignal) => () => {
      abandoned.abort(signal.reason);
      stopped.reject(signal.reason);
    };
    const signals = [connectionClosed, init.signal]
      .filter((signal) => signal instanceof AbortSignal)
      .map((signal) => ({ signal, stop: stopFor(signal) }));
    for (const { signal, stop } of signals) {
      if (signal.aborted) stop();
      signal.addEventListener("abort", stop, { once: true });
    }
    try {
      await nextTurn();
      abandoned.signal.throwIfAborted();
      const answer = respond(toBridgeRequest(url, init), abandoned.signal);
      const { body, statusCode } = await Promise.race([answer, stopped.promise]);
      return {
        ok: statusCode >= 200 && statusCode < 300,
        status: statusCode,
        statusText: STATUS_CODES[statusCode] ?? "",
        json: async () => {
          await nextTurn();
          const payload = JSON.parse(body ?? "");
          await nextTurn();
          return payload;
        },
      };
    } finally {
      for (const { signal, stop } of signals) signal.removeEventListener("abort", stop);
    }
  };
