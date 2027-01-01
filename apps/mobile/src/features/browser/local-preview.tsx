import { requireNativeModule, requireNativeView } from "expo";
import { useLayoutEffect, useRef, useState } from "react";
import { Alert, Platform, View, type ViewProps, type NativeSyntheticEvent } from "react-native";
import { BrowserLayer, BrowserFrame, PageOpening, type BrowserControls } from "./browser-frame";
import { useShownAfter } from "@/ui/use-shown-after";
import { deviceAddress } from "./device-pages";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { useRemoteSession } from "@/host-session/active-session-context";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { KeyboardInsetView } from "@/ui/keyboard-inset-view";

import { useFeedbackStore } from "@/app-shell/app-services";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { connectPreview } from "./preview-connection";

import { usePreviewNavigation, type PreviewLocation } from "./use-preview-navigation";
type Event<T> = (event: NativeSyntheticEvent<T>) => void;
const Browser = requireNativeView<
  ViewProps & {
    active: boolean;
    source: { url: string; profile: string; loopback: string };
    onConnection: Event<{ id: string }>;
    onFailure: Event<{ message: string }>;
    onLocation: Event<PreviewLocation>;
    command: { action: string; id: number; url?: string };
  }
>("OpenDucktorPreview");
const sockets = requireNativeModule<{
  read(id: string, count: number, exact: boolean): Promise<Uint8Array | null>;
  write(id: string, data: Uint8Array): Promise<void>;
  close(id: string): void;
}>("OpenDucktorPreview");

type Props = BrowserControls & {
  runnerId: string;
  workspaceId: string;
  url: string;
  reason: string | null;
  covered: boolean;
  onVisit: (url: string, title: string) => void;
  connect: ReturnType<typeof usePreviewConnections>;
  pending: boolean;
  error: string | null;
  returnToTab: (() => void) | undefined;
  openRunner: (address: string) => void;
};

function openInWorkspace(url: string, open: Props["openRunner"]) {
  const address = deviceAddress(url);
  return address ? () => open(address) : undefined;
}

export function LocalPreview(props: Props) {
  const [pageWidth, setPageWidth] = useState<number | null>(null);
  // A new native view starts at the last committed address with no pending command or history.
  return (
    <PreviewPage
      key={props.reason ? "offline" : "connected"}
      {...props}
      pageWidth={pageWidth}
      setPageWidth={setPageWidth}
    />
  );
}

function PreviewPage({
  pageWidth,
  setPageWidth,
  runnerId,
  workspaceId,
  url,
  reason,
  covered,
  pending,
  error,
  runnerName,
  showTabs,
  newTab,
  connect,
  onVisit,
  close,
  returnToTab,
  openRunner,
}: Props & { pageWidth: number | null; setPageWidth: (width: number | null) => void }) {
  const page = usePreviewNavigation(url, Platform.OS === "ios");
  const { navigate, location, failure, ready, restart } = page;

  const issue = reason ?? (failure || error);
  const opening = !ready && !issue;
  const waiting = useShownAfter(opening, 300);
  return (
    <BrowserLayer covered={covered} hidden={covered || (!!returnToTab && opening && !waiting)}>
      <BrowserFrame
        mode="device"
        pageWidth={pageWidth}
        setPageWidth={setPageWidth}
        url={location.url}
        disabled={!!reason || pending}
        loading={page.loading}
        canGoBack={page.canGoBack}
        canGoForward={page.canGoForward}
        navigate={navigate}
        submit={(text) => {
          const address = deviceAddress(text);
          if (!address) return Alert.alert("Enter a web address without a username or password.");
          page.submit(address);
        }}
        runnerName={runnerName}
        showTabs={showTabs}
        newTab={newTab}
        title={location.title}
        close={close}
        returning={!!returnToTab}
        switchMode={returnToTab ?? openInWorkspace(location.url, openRunner)}
      >
        {!reason && !failure && (
          <PreviewWebView
            key={page.attempt}
            onVisit={onVisit}
            connect={connect}
            covered={covered}
            page={page}
            pageWidth={pageWidth}
            runnerId={runnerId}
            workspaceId={workspaceId}
          />
        )}
        {issue ? (
          <PreviewProblem
            message={issue}
            retry={!reason && failure ? () => restart(location.url) : undefined}
          />
        ) : (
          opening && <PageOpening spin={waiting} />
        )}
      </BrowserFrame>
    </BrowserLayer>
  );
}

function PreviewWebView({
  runnerId,
  workspaceId,
  page,
  pageWidth,
  onVisit,
  covered,
  connect,
}: Pick<Props, "runnerId" | "workspaceId" | "covered" | "connect" | "onVisit"> & {
  pageWidth: number | null;
  page: ReturnType<typeof usePreviewNavigation>;
}) {
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const server = useRemoteSession().host.endpoint;
  const { url, webKitHost, command, onLocation, setFailure } = page;
  return (
    <KeyboardInsetView style={{ flex: 1 }} followFrames={false}>
      <View
        style={{ flex: 1, overflow: "hidden" }}
        onLayout={({ nativeEvent }) => setBounds(nativeEvent.layout)}
      >
        <Browser
          active={!covered}
          style={previewLayout(bounds, pageWidth)}
          source={{
            url,
            loopback: webKitHost ?? "",
            profile: JSON.stringify([server, runnerId, workspaceId]),
          }}
          command={command}
          onLocation={({ nativeEvent }) => {
            onLocation(nativeEvent);
            if (!nativeEvent.loading) onVisit(nativeEvent.url, nativeEvent.title);
          }}
          onFailure={(event) => setFailure(event.nativeEvent.message)}
          onConnection={({ nativeEvent }) => connect(nativeEvent.id, webKitHost)}
        />
      </View>
    </KeyboardInsetView>
  );
}

// Lay out the page at the requested width. Scale the native view and its touch targets together.
function previewLayout(
  { width, height }: { width: number; height: number },
  pageWidth: number | null,
): ViewProps["style"] {
  if (!pageWidth || !width) return { flex: 1 };
  const scale = Math.min(1, width / pageWidth);
  return {
    width: pageWidth,
    height: height / scale,
    marginLeft: Math.max(0, (width - pageWidth) / 2),
    transformOrigin: "top left",
    transform: [{ scale }],
  };
}

// Android shares the proxy across the open tabs of this browser. A connection
// must outlive the tab that received its native socket event.
export function usePreviewConnections(runnerId: string, enabled: boolean) {
  const host = useHostConnection();
  const { feedback } = useFeedbackStore();
  const lifetime = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!enabled) return;
    const current = new AbortController();
    lifetime.current = current;
    return () => {
      current.abort();
      lifetime.current = null;
    };
  }, [enabled, host, runnerId]);
  return (id: string, webKitHost?: string) => {
    if (!lifetime.current) {
      sockets.close(id);
      return;
    }
    const { signal } = lifetime.current;
    void connectPreview(
      {
        async readExactly(length) {
          const bytes = await sockets.read(id, length, true);
          if (!bytes) throw new Error("The browser closed the connection.");
          return bytes;
        },
        read: (limit) => sockets.read(id, limit, false),
        write: (bytes) => sockets.write(id, bytes),
        close: () => sockets.close(id),
      },
      host,
      runnerId,
      signal,
      webKitHost,
    ).catch((cause) => {
      if (!signal.aborted)
        feedback.show("error", "Could not connect to the preview", {
          description: errorMessage(cause),
        });
    });
  };
}

function PreviewProblem({ message, retry }: { message: string; retry: (() => void) | undefined }) {
  return (
    <View style={{ position: "absolute", top: 8, left: 12, right: 12 }}>
      <Callout
        tone="warning"
        message={message}
        action={retry ? <Button label="Retry" size="sm" onPress={retry} /> : undefined}
      />
    </View>
  );
}
