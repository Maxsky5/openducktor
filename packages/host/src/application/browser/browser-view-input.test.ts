import { expect, test } from "bun:test";
import { Effect } from "effect";
import { encodeBrowserViewFrame, type BrowserViewClientMessage } from "@openducktor/contracts";
import { receiveBrowserViewInput } from "./browser-view-input";

test("a busy wheel preserves distance and action order without blocking picture acknowledgements", async () => {
  const started = Promise.withResolvers<void>();
  const acknowledged = Promise.withResolvers<void>();
  const wheel = (y: number, deltaY: number, shift = false) => ({
    type: "wheel" as const,
    x: 10,
    y,
    deltaX: 1,
    deltaY,
    modifiers: { alt: false, ctrl: false, meta: false, shift },
  });
  const ack = { type: "picture_shown", pictureId: 1 } as const;
  const insert = { type: "insert_text", text: "done" } as const;
  const messages = [
    wheel(200, 1),
    wheel(170, 30),
    wheel(150, 20),
    ack,
    wheel(145, 5, true),
    insert,
    wheel(140, 5),
  ];
  const seen: BrowserViewClientMessage[] = [];
  let i = 0;
  await Effect.runPromise(
    receiveBrowserViewInput(
      {
        async read() {
          if (i === 1) await started.promise;
          const message = messages[i++];
          return message ? encodeBrowserViewFrame(message) : null;
        },
      },
      (message) =>
        Effect.promise(async () => {
          seen.push(message);
          if (seen.length === 1) {
            started.resolve();
            await acknowledged.promise;
          }
          if (message.type === "picture_shown") acknowledged.resolve();
        }),
    ),
  );
  expect(seen).toEqual([
    wheel(200, 1),
    ack,
    { ...wheel(150, 50), deltaX: 2 },
    wheel(145, 5, true),
    insert,
    wheel(140, 5),
  ]);
});
