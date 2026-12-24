import { Effect } from "effect";

/** The fetch that REST provider adapters use. Electron passes `net.fetch`, which uses the OS trust store. */
export type GitProviderFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const MAX_SERVER_TEXT_LENGTH = 500;

/**
 * The part of a server error text that helps the user, without its last period, so it fits inside
 * a sentence. A proxy or a wrong address can answer with an HTML page, which gives no text.
 */
export const serverErrorText = (text: string): string =>
  text.trimStart().startsWith("<")
    ? ""
    : text.trim().slice(0, MAX_SERVER_TEXT_LENGTH).replace(/\.$/u, "");

/** The JSON value of a body, or null when it is not JSON. Callers check it with a schema. */
export const parseJsonText = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** The deadline for one complete provider exchange: fetch plus the response body read. */
export const PROVIDER_REQUEST_TIMEOUT = "30 seconds";

/**
 * Runs one provider request and its body read under one abort controller and one deadline. Fetch
 * resolves when the headers arrive, so the helper keeps the controller through the body read. A
 * deadline or an interruption then aborts the request and cancels the response body instead of
 * abandoning it.
 */
export const runProviderRequest = <A, E>(
  fetchResponse: (signal: AbortSignal) => Effect.Effect<Response, E>,
  use: (response: Response) => Effect.Effect<A, E>,
  timeoutError: () => E,
): Effect.Effect<A, E> =>
  Effect.gen(function* () {
    let liveResponse: Response | undefined;
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => new AbortController()),
      (controller) =>
        Effect.gen(function* () {
          liveResponse = yield* fetchResponse(controller.signal);
          return yield* use(liveResponse);
        }),
      (controller) =>
        Effect.sync(() => {
          controller.abort();
          // An in-flight read locks the body, so this fails there. The abort above closes the
          // request and errors that read.
          void liveResponse?.body?.cancel().catch(() => undefined);
        }),
    );
  }).pipe(
    Effect.timeoutOrElse({
      duration: PROVIDER_REQUEST_TIMEOUT,
      orElse: () => Effect.fail(timeoutError()),
    }),
  );
