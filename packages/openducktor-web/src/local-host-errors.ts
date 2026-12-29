import { Effect } from "effect";
import {
  type HostErrorResponse,
  hostErrorResponseSchema,
  parseJsonWith,
} from "@openducktor/contracts";
import {
  type WebDependencyError,
  webDependencyFailure,
} from "@openducktor/remote-host/effect/web-errors";

export type LocalHostErrorPayload = { message: string; payload: HostErrorResponse | null };

/** The structured payload of a JSON error body, or null for another body. */
const parseStructuredErrorPayload = (trimmedText: string): LocalHostErrorPayload | null => {
  const payload = parseJsonWith(hostErrorResponseSchema, trimmedText);
  const message = payload?.error ?? payload?.message;
  return payload && message ? { message, payload } : null;
};

export const readLocalHostErrorPayloadEffect = (
  response: Response,
): Effect.Effect<LocalHostErrorPayload, WebDependencyError> =>
  Effect.gen(function* () {
    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: webDependencyFailure("local-web-host", "read-error-response", {
        status: response.status,
      }),
    });
    const trimmedText = text.trim();

    if (trimmedText) {
      return parseStructuredErrorPayload(trimmedText) ?? { message: trimmedText, payload: null };
    }

    return {
      message: `OpenDucktor web host request failed with status ${response.status}.`,
      payload: null,
    };
  });
