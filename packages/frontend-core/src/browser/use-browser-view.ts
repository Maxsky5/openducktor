import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type {
  BrowserPageSize,
  BrowserViewport,
  BrowserTabSummary,
  RunnerSummary,
} from "@openducktor/contracts";
import type { HostConnection } from "../connection/host-connection";
import { type BrowserViewRenderer, openBrowserView } from "./browser-view";

type View = ReturnType<typeof openBrowserView>;

export function useBrowserView({
  host,
  tab,
  instanceId,
  visible,
  takeFitClaim,
  onConnection,
  onPicture,
  onMessage,
}: BrowserViewRenderer & {
  host: HostConnection;
  tab: BrowserTabSummary;
  instanceId: RunnerSummary["instanceId"] | undefined;
  visible: boolean;
  takeFitClaim(): boolean;
  onConnection(send: View["send"] | null): void;
}) {
  const { runnerId, tabId } = tab;
  const showing = visible && tab.live && !tab.error;
  const session = useRef<View | null>(null);
  const [accepts, setAccepts] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const area = useRef<BrowserPageSize | null>(null);
  const claim = useRef(false);

  const reportArea = useCallback(() => {
    const view = session.current;
    if (!view?.ready || !area.current) return;
    view.send({ type: "page_area", ...area.current, claim: claim.current });
    claim.current = false;
  }, []);
  const setBounds = useCallback(
    ({ width, height }: BrowserPageSize) => {
      width = Math.min(3840, Math.round(width));
      height = Math.min(2160, Math.round(height));
      if (area.current?.width === width && area.current.height === height) return;
      area.current = width > 0 && height > 0 ? { width, height } : null;
      reportArea();
    },
    [reportArea],
  );

  const connected = useEffectEvent((send: View["send"] | null) => {
    if (send && takeFitClaim() && !tab.viewport && !tab.fitSize) claim.current = true;
    onConnection(send);
  });
  const picture = useEffectEvent(onPicture);
  const message = useEffectEvent(onMessage);
  useEffect(() => {
    if (!showing) return;
    setIssue(null);
    const disconnect = () => {
      session.current = null;
      setAccepts(false);
      connected(null);
    };
    const view = openBrowserView(
      host,
      { runnerId, tabId },
      {
        ready() {
          connected(view.send);
          reportArea();
        },
        inputChanged: setAccepts,
        onPicture: picture,
        onMessage: message,
        failed(reason) {
          disconnect();
          setIssue(reason);
        },
      },
    );
    session.current = view;
    return () => {
      view.close();
      if (session.current) disconnect();
    };
  }, [showing, host, runnerId, tabId, instanceId, attempt, reportArea]);

  return {
    session,
    accepts: showing && accepts,
    issue,
    retry: () => setAttempt((n) => n + 1),
    setBounds,
    async setViewport(viewport: BrowserViewport | null) {
      // A toolbar choice supersedes the opener claim even before the first picture.
      takeFitClaim();
      claim.current = viewport === null;
      if (viewport) await host.client.browserTabSetViewport({ runnerId, tabId, viewport });
      else reportArea();
    },
  };
}
