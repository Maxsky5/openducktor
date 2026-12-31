import { z } from "zod";
import {
  BROWSER_TEXT_LIMIT,
  BROWSER_TEXT_LIMIT_MESSAGE,
  type BrowserFailureCode,
  type BrowserViewClientMessage,
  type BrowserTabSummary,
  type BrowserPageSize,
  sameBrowserViewport,
} from "@openducktor/contracts";
import { Duration, Deferred, Effect, Exit, Queue } from "effect";
import {
  BROWSER_VIDEO_MAX_SIDE,
  type BrowserVideoPort,
  type BrowserVideoEncoder,
} from "../../ports/browser-video-port";
import type { BrowserEnginePort } from "../../ports/browser-engine-port";
import type { BrowserService } from "./browser-service-types";
import { BrowserServiceError } from "./browser-service-error";
import type { BrowserTabRegistry } from "./browser-tab-registry";
import type { BrowserPicker } from "./browser-picker";
import type { BrowserTabService } from "./browser-tab-service";
import { receiveBrowserViewInput } from "./browser-view-input";
import { createBrowserViewOutput } from "./browser-view-output";
import type { BrowserHostTabSession } from "./browser-host-tab-session";

// At 60 fps the video path can take two extra refreshes to encode and decode.
const MAX_JPEG_PICTURES = 6;
const MAX_VIDEO_FRAMES = 8;
const MOTION_HOLD_MS = 250;
// Chromium's AnimatedContentSampler can lock onto one damage rectangle after
// a second and skip other updates. Leave 150 ms for delivery and scheduling.
const MOTION_CAPTURE_MS = 850;
const pictureSchema = z.object({ data: z.string(), sessionId: z.int() });
const accepts = (tab: BrowserTabSummary) =>
  tab.live &&
  !tab.error &&
  !tab.prompts.some((p) => p.kind === "dialog" || p.kind === "certificate");
const keys = new Map(
  Object.entries({
    Enter: 13,
    Tab: 9,
    Backspace: 8,
    Delete: 46,
    Escape: 27,
    ArrowLeft: 37,
    ArrowRight: 39,
    ArrowUp: 38,
    ArrowDown: 40,
    Home: 36,
    End: 35,
    PageUp: 33,
    PageDown: 34,
    Space: 32,
  }),
);
const mask = ({
  alt,
  ctrl,
  meta,
  shift,
}: Extract<BrowserViewClientMessage, { type: "key" }>["modifiers"]) =>
  Number(alt) + 2 * Number(ctrl) + 4 * Number(meta) + 8 * Number(shift);

export const createBrowserView =
  ({
    engine,
    video,
    registry,
    tabs,
    picker,
  }: {
    engine: BrowserEnginePort;
    video: BrowserVideoPort | undefined;
    registry: BrowserTabRegistry;
    tabs: BrowserTabService;
    picker: BrowserPicker;
  }): BrowserService["view"] =>
  (tabId, clientId, stream) => {
    const failure = (cause: unknown) =>
      new BrowserServiceError({
        operation: "browser.view",
        tabId,
        code: "browser_action_failed",
        message:
          cause instanceof Error ? cause.message : "The browser page stopped. Retry to open it.",
      });
    return Effect.scoped(
      Effect.gen(function* () {
        const host = yield* tabs.requireLive(tabId, "browser.view");
        const record = yield* registry.require(tabId, "browser.view");
        yield* engine.holdWake(tabId);
        const session = yield* engine.openSession(tabId);
        const id = crypto.randomUUID();
        const stopped = Deferred.makeUnsafe<void, BrowserServiceError>();
        const stop = (cause: unknown) => Deferred.doneUnsafe(stopped, Exit.fail(failure(cause)));
        let requestedEncoder: BrowserVideoEncoder | undefined;
        let encoder: BrowserVideoEncoder | undefined;
        let pictureId = 0;
        let awaiting: number | null = null;
        let shown = 0;
        const captureFull = () =>
          pictureId - shown >= (encoder ? MAX_VIDEO_FRAMES : MAX_JPEG_PICTURES);
        let motion = false;
        let movingUntil = 0;
        let renewAt = 0;
        let previous = 0;
        let viewWidth = Infinity;
        const captureChanges = yield* Queue.dropping<void>(1);
        const updateCapture = () => Queue.offerUnsafe(captureChanges, undefined);
        let picking = false;
        let pendingCut: number | null = null;
        const finishCut = (requestId: number | null, written: boolean) =>
          host.evaluate(`globalThis.__odtFinishCut(${JSON.stringify(id)},${requestId},${written})`);
        let buttons = 0;
        let pageState = { cursor: "default", editable: false };
        let available = accepts(record.summary);
        const { send, reply, writer } = yield* createBrowserViewOutput(stream);
        const reportFailure = (code: BrowserFailureCode, message: string) =>
          reply({ type: "protocol_error", tabId, failure: { code, message } });
        const viewer: NonNullable<Parameters<BrowserHostTabSession["viewer"]>[1]> = {
          anchors: [],
          resized: updateCapture,
          state(value) {
            pageState = value;
            send({ type: "page_state", ...value, acceptsInput: available });
          },
          boxes(boxes) {
            send({ type: "anchor_boxes", tabId, boxes });
          },
          reveal(box) {
            send({ type: "reveal", box });
          },
        };
        const unsubscribe = registry.onTabChange((prev, next) => {
          if (prev?.tabId !== tabId) return;
          if (!next?.live) {
            stop(new Error("The browser page closed."));
            return;
          }
          if (available !== accepts(next)) {
            available = accepts(next);
            viewer.state(pageState);
          }
        });
        const detach = session.onDetached((reason) => stop(new Error(reason)));
        const off = session.subscribe(({ method, params }) => {
          if (method !== "Page.screencastFrame") return;
          const picture = pictureSchema.safeParse(params);
          const size: BrowserPageSize | null = host.pageSize();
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
            detach();
            unsubscribe();
            if (pendingCut !== null) yield* finishCut(null, false).pipe(Effect.ignore);
            if (picking) yield* picker.setEnabled(tabId, false, id).pipe(Effect.ignore);
            yield* host.viewer(id, null).pipe(Effect.ignore);
            yield* session.send("Page.stopScreencast").pipe(Effect.ignore);
          }),
        );
        const resize = yield* tabs.attachViewport(tabId, clientId, id);
        yield* host.awaitPageSizeAfter(
          host.viewer(id, viewer),
          () => !host.pageSize(),
          Duration.seconds(5),
        );
        yield* session.send("Emulation.setFocusEmulationEnabled", { enabled: true });
        let captured = host.pageSize();
        const start = () => {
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

        yield* start();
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
            const changeFormat = requestedEncoder
              ? encoder !== requestedEncoder
              : motion !== moving;
            motion = moving;
            if (renew || changeFormat || !sameBrowserViewport(size, captured)) {
              captured = size;
              previous = 0;
              yield* session.send("Page.stopScreencast");
              renewAt = now + MOTION_CAPTURE_MS;
              yield* start();
            } else if (sessionId !== null) {
              yield* session.send("Page.screencastFrameAck", { sessionId });
            }
          }),
        );

        const input = (message: BrowserViewClientMessage) =>
          Effect.gen(function* () {
            if ("tabId" in message && message.tabId !== tabId)
              return yield* failure(new Error("Tab mismatch."));
            if (message.type === "video") {
              if (!video || requestedEncoder)
                return yield* failure(new Error("Cannot start video. Reopen this view."));
              requestedEncoder = yield* video().pipe(Effect.mapError(failure));
              updateCapture();
              return;
            }
            if (message.type === "picture_shown") {
              if (message.pictureId > shown && message.pictureId <= pictureId) {
                const paused = captureFull();
                shown = message.pictureId;
                if (paused) updateCapture();
              }
              return;
            }
            if (message.type === "page_area") {
              viewWidth = message.width;
              if (record.summary.surface === "panel")
                yield* resize({ width: message.width, height: message.height }, message.claim);
              return;
            }
            if (message.type === "picker") {
              if (!available && message.enabled) return;
              yield* picker.setEnabled(tabId, message.enabled, id);
              picking = message.enabled;
              return;
            }
            if (!available) return;
            if (
              message.type === "wheel" ||
              (message.type === "pointer" && message.action === "down")
            ) {
              movingUntil = performance.now() + MOTION_HOLD_MS;
              if (!motion) updateCapture();
            }
            switch (message.type) {
              case "pointer": {
                if (picking) return;
                const bit = { left: 1, middle: 4, right: 2, none: 0 }[message.button];
                if (message.action === "down") buttons |= bit;
                if (message.action === "up") buttons &= ~bit;
                yield* session.send("Input.dispatchMouseEvent", {
                  type: { move: "mouseMoved", down: "mousePressed", up: "mouseReleased" }[
                    message.action
                  ],
                  buttons,
                  x: message.x,
                  y: message.y,
                  clickCount: message.clickCount,
                  button: message.button,
                  modifiers: mask(message.modifiers),
                });
                // A shared focus event can precede the click or come from another viewer.
                if (message.action === "up" && message.tapId !== undefined && available) {
                  const { tapId } = message;
                  yield* host.evaluate("globalThis.__odtEditable()").pipe(
                    Effect.matchEffect({
                      onSuccess: (editable) =>
                        reply({ type: "tap_result", tapId, editable: editable === true }),
                      onFailure: (error) => reportFailure(error.code, error.message),
                    }),
                  );
                }
                break;
              }
              case "wheel":
                yield* session.send("Input.dispatchMouseEvent", {
                  type: "mouseWheel",
                  x: message.x,
                  y: message.y,
                  deltaX: message.deltaX,
                  deltaY: message.deltaY,
                  modifiers: mask(message.modifiers),
                });
                break;
              case "key":
                yield* session.send("Input.dispatchKeyEvent", {
                  type:
                    message.action === "down" ? (message.text ? "keyDown" : "rawKeyDown") : "keyUp",
                  key: message.key,
                  code: message.code,
                  windowsVirtualKeyCode:
                    keys.get(message.code) ??
                    (message.key.length === 1 ? message.key.toUpperCase().charCodeAt(0) : 0),
                  text: message.text ?? "",
                  autoRepeat: message.repeat,
                  modifiers: mask(message.modifiers),
                });
                break;
              case "compose":
                yield* session.send("Input.imeSetComposition", {
                  text: message.text,
                  selectionStart: message.selectionStart,
                  selectionEnd: message.selectionEnd,
                });
                break;
              case "insert_text":
                yield* session.send("Input.insertText", { text: message.text });
                break;
              case "copy": {
                const { requestId, cut } = message;
                const text = yield* host.readSelectedText(
                  cut ? { viewId: id, requestId } : undefined,
                );
                if (!text) {
                  if (!cut) yield* reply({ type: "copied", requestId, text: "" });
                  break;
                }
                if (text.length > BROWSER_TEXT_LIMIT) {
                  yield* reportFailure("message_too_large", BROWSER_TEXT_LIMIT_MESSAGE);
                  break;
                }
                if (cut) pendingCut = requestId;
                yield* reply({
                  type: "copied",
                  requestId,
                  text,
                  ...(cut && { cut: true as const }),
                });
                break;
              }
              case "cut_result": {
                if (pendingCut !== message.requestId) break;
                pendingCut = null;
                const removed = yield* finishCut(message.requestId, message.written);
                if (message.written && !removed)
                  yield* reportFailure(
                    "browser_action_failed",
                    "Text copied. The selection changed or cannot be deleted.",
                  );
                break;
              }
              case "picker_hover":
                if (picking)
                  yield* reply({
                    type: "picker_target",
                    tabId,
                    x: message.x,
                    y: message.y,
                    target: yield* picker.hover(tabId, message.x, message.y, message.width),
                  });
                break;
              case "anchors":
                viewer.anchors = message.anchors;
                yield* host.viewer(id, viewer);
                break;
              case "reveal_anchor":
                yield* host.evaluate(
                  `globalThis.__odtRevealAnchor(${JSON.stringify(message.annotationId)},${JSON.stringify(id)})`,
                );
                break;
            }
          });
        const receive = receiveBrowserViewInput(stream, input);
        yield* Effect.raceAllFirst([receive, writer, capture, Deferred.await(stopped)]);
      }),
    ).pipe(Effect.mapError(failure));
  };
