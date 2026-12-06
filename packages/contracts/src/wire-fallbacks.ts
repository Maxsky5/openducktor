import { z } from "zod";

/**
 * Host data values that an older client reads as a fallback when a newer host sends a value that
 * the client does not know, such as a new theme. `readWire` of `packages/host-client` applies the
 * fallback. The host still checks its input with the strict schema.
 */
export const wireFallbacks = z.registry<{ fallback: z.$output }>();
