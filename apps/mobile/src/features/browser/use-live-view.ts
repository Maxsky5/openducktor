import { useEffect, useRef, useState } from "react";
import type { BrowserTabSummary, RunnerSummary } from "@openducktor/contracts";
import type { HostConnection } from "@openducktor/frontend-core/connection/host-connection";
import { useBrowserView } from "@openducktor/frontend-core/browser/use-browser-view";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { IsolatedPageHandle } from "@/rich-content/isolated-page/isolated-page-view";
import {
  encodePicture,
  type PageCommand,
  type PageEvent,
} from "@/rich-content/isolated-page/browser-messages";
import { encodeBase64 } from "@openducktor/frontend-core/lib/base64";

const modifiers = { ctrl: false, shift: false, alt: false, meta: false };

export function useLiveView({
  host,
  tab,
  instanceId,
  reason,
  claim,
  screen,
  copy,
  notify,
  video,
}: {
  host: HostConnection;
  tab: BrowserTabSummary;
  instanceId: RunnerSummary["instanceId"] | undefined;
  reason: string | null;
  claim: boolean;
  screen: boolean;
  copy: (text: string) => void;
  notify: (message: string) => void;
  video?:
    | {
        ready: boolean;
        layout(value: Extract<PageEvent, { type: "layout" }>): void;
        decode(id: number, bytes: Uint8Array): Promise<void>;
      }
    | undefined;
}) {
  const { runnerId, tabId } = tab;
  const client = host.client;
  const [failure, setFailure] = useState("");
  const [pageKey, setPageKey] = useState(0);
  const [readyKey, setReadyKey] = useState<number | null>(null);
  const [pageFailure, setPageFailure] = useState<string | null>(null);
  const [hasPicture, setHasPicture] = useState(false);
  const [typing, setTyping] = useState(false);
  const initialFit = useRef(claim);
  const handle = useRef<IsolatedPageHandle<PageCommand>>(null);
  // The runner restarts picture IDs when the stream changes. The WebView can outlive a stream.
  const nextPictureId = useRef(0);
  const pictures = useRef(new Map<number, () => void>());
  const videoSize = useRef<{ width: number; height: number } | null>(null);
  const nextTapId = useRef(0);
  const pendingTap = useRef<number | null>(null);
  const { session, accepts, issue, retry, setBounds, setViewport } = useBrowserView({
    host,
    tab,
    instanceId,
    visible:
      (!video || video.ready) && screen && !reason && pageFailure === null && readyKey === pageKey,
    takeFitClaim() {
      const fit = initialFit.current;
      initialFit.current = false;
      return fit;
    },
    onConnection(send) {
      if (send) {
        setFailure("");
        if (video) send({ type: "video", codec: "vp8" });
      } else {
        pendingTap.current = null;
        pictures.current.clear();
        videoSize.current = null;
      }
    },
    onPicture(message, bytes, frame) {
      const pictureId = ++nextPictureId.current;
      pictures.current.set(pictureId, frame.shown);
      if (message.codec === "vp8") {
        if (!video) return frame.fail(new Error("Unexpected browser video."));
        const { width, height } = message;
        if (videoSize.current?.width !== width || videoSize.current?.height !== height) {
          videoSize.current = { width, height };
          handle.current?.post({ type: "video", width, height });
        }
        void video
          .decode(pictureId, bytes)
          .catch((cause) => frame.fail(new Error(errorMessage(cause))));
        return;
      }
      const view = handle.current;
      if (view?.postBinary) {
        void view
          .postBinary(encodePicture(pictureId, message.width, message.height, bytes))
          .catch((cause) => {
            if (!frame.signal.aborted)
              frame.fail(
                new Error("Cannot display this picture. " + errorMessage(cause), { cause }),
              );
          });
      } else view?.post({ ...message, pictureId, jpeg: encodeBase64(bytes) });
    },
    onMessage(message) {
      if (message.type === "copied") {
        if (message.text) copy(message.text);
        else notify("Touch and hold a word, then drag across the text you want to copy.");
      }
      if (message.type === "protocol_error") notify(message.failure.message);
      if (message.type === "page_state" && !message.acceptsInput) pendingTap.current = null;
      if (message.type === "tap_result" && message.tapId === pendingTap.current)
        keyboard(message.editable);
    },
  });
  function keyboard(open: boolean) {
    pendingTap.current = null;
    if (!session.current?.ready) return;
    if (open) handle.current?.focus();
    handle.current?.post({ type: "keyboard", open });
  }
  const endPage = (message: string | null) => {
    session.current?.close();
    setHasPicture(false);
    setTyping(false);
    setReadyKey(null);
    setPageFailure(message);
    if (message === null) setPageKey((key) => key + 1);
  };

  const report = (cause: unknown) => setFailure(errorMessage(cause));
  const requested = useRef(false);
  useEffect(() => {
    if (tab.started) requested.current = false;
    if (screen && !tab.started && !tab.error && !requested.current && !reason) {
      requested.current = true;
      void client.browserTabStart({ runnerId, tabId }).catch(report);
    }
  }, [client, reason, runnerId, screen, tabId, tab.started, tab.error]);
  function onPicture(id: number) {
    const shown = pictures.current.get(id);
    if (!shown) return;
    if (!hasPicture) setHasPicture(true);
    for (const key of pictures.current.keys()) if (key <= id) pictures.current.delete(key);
    shown();
  }
  const onMessage = (message: PageEvent) => {
    const view = session.current;
    if (message.type === "failed") {
      endPage(message.message);
      return;
    }
    if (message.type === "picture_shown") return onPicture(message.pictureId);
    if (message.type === "layout") {
      video?.layout(message);
      return;
    }
    if (message.type === "focus") {
      setTyping(message.active);
      return;
    }
    if (!accepts || !view?.ready) return;
    if (message.type === "insert_text") {
      view.send(message);
      return;
    }
    if (message.type === "key") {
      const { key } = message;
      for (const action of ["down", "up"] as const)
        view.send({
          type: "key",
          action,
          key,
          code: key,
          text: key === "Enter" && action === "down" ? "\r" : null,
          repeat: false,
          modifiers,
        });
      return;
    }
    if (message.type === "scroll") {
      view.send({ ...message, type: "wheel", modifiers });
      return;
    }

    const pointer = {
      type: "pointer",
      x: message.x,
      y: message.y,
      clickCount: 1,
      button: "left",
      modifiers,
    } as const;
    if (message.action !== "tap") {
      view.send({ ...pointer, action: message.action });
      return;
    }
    const tapId = ++nextTapId.current;
    pendingTap.current = tapId;
    view.send({ ...pointer, action: "down" });
    view.send({ ...pointer, action: "up", tapId });
  };
  return {
    onPicture,
    failure: issue ?? failure,
    pageKey,
    pageFailure,
    typing,
    onMessage,
    onReady: () => setReadyKey(pageKey),
    onFailure: (message: string) => endPage(message),
    onRestart: () => endPage(null),
    report,
    setFailure,
    retry: () => (pageFailure !== null ? endPage(null) : retry()),
    session,
    keyboard,
    handle,
    accepts,
    hasPicture,
    setBounds,
    setViewport,
  };
}
