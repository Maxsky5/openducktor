import { z } from "zod";
import { type BrowserPageSize, sameBrowserViewport } from "@openducktor/contracts";
import { Effect, Queue } from "effect";
import type { CdpSession } from "../../ports/browser-engine-port";
import type { BrowserHostTabSession } from "./browser-host-tab-session";
import type { BrowserViewOutput } from "./browser-view-output";
import {
  BROWSER_VIDEO_MAX_SIDE,
  type BrowserVideoPort,
  type BrowserVideoEncoder,
} from "../../ports/browser-video-port";

// At 60 fps the video path can take two extra refreshes to encode and decode.
const MAX_JPEG_PICTURES = 6;
const MAX_VIDEO_FRAMES = 8;
const MOTION_HOLD_MS = 250;
// Chromium's AnimatedContentSampler can lock onto one damage rectangle after
// a second and skip other updates. Leave 150 ms for delivery and scheduling.
const MOTION_CAPTURE_MS = 850;
const pictureSchema = z.object({ data: z.string(), sessionId: z.int() });

export function createBrowserCapture(
  session: CdpSession,
  host: Pick<BrowserHostTabSession, "pageSize">,
  video: BrowserVideoPort | undefined,
  send: BrowserViewOutput["send"],
  stop: (cause: Error) => void,
) {
  return Effect.gen(function* () {
    let requestedEncoder: BrowserVideoEncoder | undefined;
    let encoder: BrowserVideoEncoder | undefined;
    let pictureId = 0;
    let awaiting: number | null = null;
    let shown = 0;
    const captureFull = () => pictureId - shown >= (encoder ? MAX_VIDEO_FRAMES : MAX_JPEG_PICTURES);
    let motion = false;
    let movingUntil = 0;
    let renewAt = 0;
    let previous = 0;
    let viewWidth = Infinity;
    const captureChanges = yield* Queue.dropping<void>(1);
    const updateCapture = () => Queue.offerUnsafe(captureChanges, undefined);
    const off = session.subscribe(({ method, params }) => {
      if (method !== "Page.screencastFrame") return;
      const picture = pictureSchema.safeParse(params);
      const size = host.pageSize();
      if (!picture.success || !size) {
        stop(new Error("The browser did not report its picture size."));
        return;
      }
      const { data, sessionId } = picture.data;
      awaiting = sessionId;
      const now = performance.now();
      if (now - previous < 150 && previous > 0) movingUntil = now + MOTION_HOLD_MS;
      previous = now;
      send(
        { type: "picture", pictureId: ++pictureId, ...size },
        Buffer.from(data, "base64"),
        encoder,
      );
      updateCapture();
    });

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        off();
        yield* session.send("Page.stopScreencast").pipe(Effect.ignore);
      }),
    );
    let captured: BrowserPageSize | null = null;
    const start = () => {
      captured = host.pageSize();
      encoder = requestedEncoder;
      return session.send("Page.startScreencast", {
        format: "jpeg",
        ...(encoder
          ? { quality: 85, maxWidth: BROWSER_VIDEO_MAX_SIDE, maxHeight: BROWSER_VIDEO_MAX_SIDE }
          : motion && captured
            ? {
                quality: 75,
                maxWidth: Math.min(captured.width, viewWidth * 2),
                maxHeight: captured.height,
              }
            : { quality: 90 }),
        maxFramesInFlight: 1,
        sendLastFrame: true,
      });
    };

    // Chromium paces each screencast. Only a full window waits for the viewer.
    const capture = Effect.forever(
      Effect.gen(function* () {
        if (motion && !captureFull()) {
          yield* Effect.raceFirst(
            Queue.take(captureChanges),
            Effect.sleep(Math.max(0, movingUntil - performance.now())),
          );
        } else {
          yield* Queue.take(captureChanges);
        }
        if (captureFull()) return;
        const size = host.pageSize();
        const sessionId = awaiting;
        awaiting = null;
        const now = performance.now();
        const moving = now < movingUntil;
        // Renew only on a new picture. A still page needs one final full-size capture.
        const renew = motion && sessionId !== null && now >= renewAt;
        // Video keeps a fixed capture size during gestures and idle periods.
        const changeFormat = requestedEncoder ? encoder !== requestedEncoder : motion !== moving;
        motion = moving;
        if (renew || changeFormat || !sameBrowserViewport(size, captured)) {
          previous = 0;
          yield* session.send("Page.stopScreencast");
          renewAt = now + MOTION_CAPTURE_MS;
          yield* start();
        } else if (sessionId !== null) {
          yield* session.send("Page.screencastFrameAck", { sessionId });
        }
      }),
    );

    return {
      start: Effect.suspend(start),
      run: capture,
      resized: updateCapture,
      setWidth(width: number) {
        viewWidth = width;
      },
      activity() {
        movingUntil = performance.now() + MOTION_HOLD_MS;
        if (!motion) updateCapture();
      },
      shown(id: number) {
        if (id <= shown || id > pictureId) return;
        const paused = captureFull();
        shown = id;
        if (paused) updateCapture();
      },
      enableVideo: Effect.gen(function* () {
        if (!video || requestedEncoder)
          return yield* Effect.fail(new Error("Cannot start video. Reopen this view."));
        requestedEncoder = yield* video();
        updateCapture();
      }),
    };
  });
}
