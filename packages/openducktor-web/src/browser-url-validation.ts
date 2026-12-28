import { Effect } from "effect";
import { WebValidationError } from "@openducktor/remote-host/effect/web-errors";

// Keep mount paths separate from unprefixed HTTP and WebSocket route namespaces.
const BACKEND_ROUTE_NAMESPACES = new Set([
  "health",
  "session",
  "shutdown",
  "channel",
  "local-attachment-preview",
  "media-preview",
  "task-assets",
  "terminal",
  "browser",
]);

export const parseBasePathEffect = (
  raw: string,
  flag: string,
): Effect.Effect<string, WebValidationError> =>
  Effect.gen(function* () {
    const trimmed = raw.trim().replace(/\/+$/u, "");
    const segments = trimmed.split("/");
    if (
      trimmed === "" ||
      !/^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/u.test(trimmed) ||
      segments.includes(".") ||
      segments.includes("..")
    ) {
      return yield* new WebValidationError({
        message: `Invalid ${flag} value: ${raw}. Expected a path starting with / with no empty, dot, or double-dot segments, query string, or fragment.`,
        field: flag,
        details: { raw },
      });
    }
    if (BACKEND_ROUTE_NAMESPACES.has(segments[1] ?? "")) {
      return yield* new WebValidationError({
        message: `Invalid ${flag} value: ${raw}. The first path segment conflicts with a backend route namespace. Use /api or another nonconflicting path.`,
        field: flag,
        details: { raw },
      });
    }
    return trimmed;
  });
