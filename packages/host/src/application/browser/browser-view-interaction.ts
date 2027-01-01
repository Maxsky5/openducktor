import {
  BROWSER_TEXT_LIMIT,
  BROWSER_TEXT_LIMIT_MESSAGE,
  type BrowserFailureCode,
  type BrowserViewClientMessage,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { CdpSession } from "../../ports/browser-engine-port";
import type { BrowserHostTabSession, PageViewer } from "./browser-host-tab-session";
import type { BrowserPicker } from "./browser-picker";
import type { BrowserViewOutput } from "./browser-view-output";
import { browserKeyEvent, modifierMask } from "./browser-view-key";

type Interaction = Exclude<
  BrowserViewClientMessage,
  { type: "video" | "picture_shown" | "page_area" }
>;

export function createBrowserInteraction({
  tabId,
  id,
  host,
  session,
  picker,
  viewer,
  reply,
  available,
  activity,
}: {
  tabId: string;
  id: string;
  host: BrowserHostTabSession;
  session: CdpSession;
  picker: BrowserPicker;
  viewer: PageViewer;
  reply: BrowserViewOutput["reply"];
  available(): boolean;
  activity(): void;
}) {
  return Effect.gen(function* () {
    let picking = false;
    let pendingCut: number | null = null;
    let buttons = 0;
    const reportFailure = (code: BrowserFailureCode, message: string) =>
      reply({ type: "protocol_error", tabId, failure: { code, message } });

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        if (pendingCut !== null) yield* host.finishCut(id, null, false).pipe(Effect.ignore);
        if (picking) yield* picker.setEnabled(tabId, false, id).pipe(Effect.ignore);
      }),
    );
    return (message: Interaction) =>
      Effect.gen(function* () {
        if (message.type === "picker") {
          if (!available() && message.enabled) return;
          yield* picker.setEnabled(tabId, message.enabled, id);
          picking = message.enabled;
          return;
        }
        if (!available()) return;
        if (message.type === "wheel" || (message.type === "pointer" && message.action === "down")) {
          activity();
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
              modifiers: modifierMask(message.modifiers),
            });
            // A shared focus event can precede the click or come from another viewer.
            if (message.action === "up" && message.tapId !== undefined && available()) {
              const { tapId } = message;
              yield* host.isEditable().pipe(
                Effect.matchEffect({
                  onSuccess: (editable) => reply({ type: "tap_result", tapId, editable }),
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
              modifiers: modifierMask(message.modifiers),
            });
            break;
          case "key":
            yield* session.send("Input.dispatchKeyEvent", browserKeyEvent(message));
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
            const text = yield* host.readSelectedText(cut ? { viewId: id, requestId } : undefined);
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
            const removed = yield* host.finishCut(id, message.requestId, message.written);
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
            yield* host.revealAnchor(message.annotationId, id);
            break;
        }
      });
  });
}
