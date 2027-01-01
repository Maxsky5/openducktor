import {
  browserViewClientSchema,
  createBrowserViewReader,
  type BrowserViewClientMessage,
} from "@openducktor/contracts";
import { Deferred, Effect, Queue } from "effect";
import type { RunnerStream } from "../../ports/runner-stream-port";

type Wheel = Extract<BrowserViewClientMessage, { type: "wheel" }>;
type WheelAction = { message: Wheel; started: boolean; done: Deferred.Deferred<void> };

function mergeWheel(pending: Wheel, next: Wheel): boolean {
  const a = pending.modifiers;
  const b = next.modifiers;
  if (a.alt !== b.alt || a.ctrl !== b.ctrl || a.meta !== b.meta || a.shift !== b.shift)
    return false;
  pending.x = next.x;
  pending.y = next.y;
  pending.deltaX += next.deltaX;
  pending.deltaY += next.deltaY;
  return true;
}

/** Chrome can spend one refresh on a wheel command. Keep at most one action
 * waiting and let picture acknowledgements release the capture window immediately.
 */
export function receiveBrowserViewInput<E, R>(
  stream: Pick<RunnerStream, "read">,
  input: (message: BrowserViewClientMessage) => Effect.Effect<void, E, R>,
) {
  return Effect.gen(function* () {
    const read = createBrowserViewReader(512 * 1024);
    const actions = yield* Queue.bounded<WheelAction | null>(1);
    let lastWheel: WheelAction | null = null;
    const receive = Effect.gen(function* () {
      while (true) {
        const chunk = yield* Effect.tryPromise({
          try: () => stream.read(),
          catch: (cause) =>
            cause instanceof Error ? cause : new Error("Cannot read browser input."),
        });
        if (!chunk) {
          yield* Queue.offer(actions, null);
          return;
        }
        const messages = yield* Effect.try({
          try: () =>
            Array.from(read(chunk), ({ header, body }) => {
              if (body) throw new Error();
              return browserViewClientSchema.parse(JSON.parse(header));
            }),
          catch: () => new Error("Invalid browser input."),
        });
        for (const message of messages) {
          if (message.type !== "wheel") {
            if (message.type !== "picture_shown" && lastWheel) {
              yield* Deferred.await(lastWheel.done);
            }
            yield* input(message);
            continue;
          }
          if (lastWheel && !lastWheel.started && mergeWheel(lastWheel.message, message)) continue;
          lastWheel = { message, started: false, done: yield* Deferred.make<void>() };
          yield* Queue.offer(actions, lastWheel);
        }
      }
    });
    const dispatch = Effect.gen(function* () {
      while (true) {
        const action = yield* Queue.take(actions);
        if (!action) return;
        action.started = true;
        yield* input(action.message);
        if (action === lastWheel) lastWheel = null;
        yield* Deferred.succeed(action.done, undefined);
      }
    });
    yield* Effect.all([receive, dispatch], { concurrency: 2, discard: true });
  });
}
