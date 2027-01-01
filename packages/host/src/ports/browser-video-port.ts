import type { Effect, Scope } from "effect";

export const BROWSER_VIDEO_MAX_SIDE = 1280;

export type BrowserVideoEncoder = (jpeg: Uint8Array) => Effect.Effect<Uint8Array, Error>;
export type BrowserVideoPort = () => Effect.Effect<BrowserVideoEncoder, Error, Scope.Scope>;
