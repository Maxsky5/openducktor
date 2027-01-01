import type { BrowserViewClientMessage, BrowserTabSummary } from "@openducktor/contracts";
import { Duration, Deferred, Effect, Exit } from "effect";
import type { BrowserVideoPort } from "../../ports/browser-video-port";
import { createBrowserCapture } from "./browser-view-capture";
import { createBrowserInteraction } from "./browser-view-interaction";
import type { BrowserEnginePort } from "../../ports/browser-engine-port";
import type { BrowserService } from "./browser-service-types";
import { BrowserServiceError } from "./browser-service-error";
import type { BrowserTabRegistry } from "./browser-tab-registry";
import type { BrowserPicker } from "./browser-picker";
import type { BrowserTabService } from "./browser-tab-service";
import { receiveBrowserViewInput } from "./browser-view-input";
import { createBrowserViewOutput } from "./browser-view-output";
import type { PageViewer } from "./browser-host-tab-session";

const accepts = (tab: BrowserTabSummary) =>
  tab.live &&
  !tab.error &&
  !tab.prompts.some((p) => p.kind === "dialog" || p.kind === "certificate");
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
        let pageState = { cursor: "default", editable: false };
        let available = accepts(record.summary);
        const { send, reply, writer } = yield* createBrowserViewOutput(stream);

        const capture = yield* createBrowserCapture(session, host, video, send, stop);
        const viewer: PageViewer = {
          anchors: [],
          resized: capture.resized,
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

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            detach();
            unsubscribe();
            yield* host.viewer(id, null).pipe(Effect.ignore);
          }),
        );
        const resize = yield* tabs.attachViewport(tabId, clientId, id);
        yield* host.awaitPageSizeAfter(
          host.viewer(id, viewer),
          () => !host.pageSize(),
          Duration.seconds(5),
        );
        yield* session.send("Emulation.setFocusEmulationEnabled", { enabled: true });

        yield* capture.start;
        const interact = yield* createBrowserInteraction({
          tabId,
          id,
          host,
          session,
          picker,
          viewer,
          reply,
          available: () => available,
          activity: capture.activity,
        });
        const input = (message: BrowserViewClientMessage) =>
          Effect.gen(function* () {
            if ("tabId" in message && message.tabId !== tabId)
              return yield* failure(new Error("Tab mismatch."));
            switch (message.type) {
              case "video":
                yield* capture.enableVideo;
                break;
              case "picture_shown":
                capture.shown(message.pictureId);
                break;
              case "page_area":
                capture.setWidth(message.width);
                if (record.summary.surface === "panel")
                  yield* resize({ width: message.width, height: message.height }, message.claim);
                break;
              default:
                yield* interact(message);
            }
          });
        const receive = receiveBrowserViewInput(stream, input);
        yield* Effect.raceAllFirst([receive, writer, capture.run, Deferred.await(stopped)]);
      }),
    ).pipe(Effect.mapError(failure));
  };
