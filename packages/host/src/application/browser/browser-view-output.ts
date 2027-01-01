import type { BrowserVideoEncoder } from "../../ports/browser-video-port";
import { encodeBrowserViewFrame, type BrowserViewServerMessage } from "@openducktor/contracts";
import { Deferred, Effect, Queue } from "effect";
import type { RunnerStream } from "../../ports/runner-stream-port";

type State = Extract<
  BrowserViewServerMessage,
  { type: "picture" | "page_state" | "anchor_boxes" | "reveal" }
>;
type Update = {
  message: State;
  body: Uint8Array | undefined;
  encoder: BrowserVideoEncoder | undefined;
};
type Reply = { done: Deferred.Deferred<void>; bytes: Uint8Array };

/** A slow write keeps at most one update per state type and one reply from the input loop. */
export const createBrowserViewOutput = (stream: Pick<RunnerStream, "write">) =>
  Effect.gen(function* () {
    const writes = yield* Queue.unbounded<Update | Reply>();
    const pending = new Map<State["type"], Update>();
    const send = (message: State, body?: Uint8Array, encoder?: BrowserVideoEncoder) => {
      const update = pending.get(message.type);
      if (update) {
        update.message = message;
        update.body = body;
        update.encoder = encoder;
        return;
      }
      const next = { message, body, encoder };
      pending.set(message.type, next);
      Queue.offerUnsafe(writes, next);
    };
    const reply = (message: Exclude<BrowserViewServerMessage, State>) =>
      Effect.gen(function* () {
        const done = yield* Deferred.make<void>();
        yield* Queue.offer(writes, { bytes: encodeBrowserViewFrame(message), done });
        yield* Deferred.await(done);
      });
    const writer = Effect.forever(
      Effect.gen(function* () {
        const item = yield* Queue.take(writes);
        let bytes: Uint8Array;
        if ("message" in item) {
          const { message, body, encoder } = item;
          pending.delete(message.type);
          // Supersede captures before encoding. A VP8 delta can depend on any earlier output.
          if (encoder && message.type === "picture" && body) {
            const frame = yield* encoder(body);
            bytes = encodeBrowserViewFrame({ ...message, codec: "vp8" }, frame);
          } else bytes = encodeBrowserViewFrame(message, body);
        } else bytes = item.bytes;
        yield* Effect.tryPromise({
          try: () => stream.write(bytes),
          catch: (cause) =>
            cause instanceof Error ? cause : new Error("Cannot write the browser view."),
        });
        if ("done" in item) yield* Deferred.succeed(item.done, undefined);
      }),
    );
    return { send, reply, writer };
  });

export type BrowserViewOutput = Effect.Success<ReturnType<typeof createBrowserViewOutput>>;
