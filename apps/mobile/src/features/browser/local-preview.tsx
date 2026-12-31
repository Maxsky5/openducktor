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
import { loopbackLink } from "@openducktor/frontend-core/browser/browser-links";
import { connectPreview } from "./preview-connection";

type PreviewLocation = {
  url: string;
  title: string;
  back: boolean;
  forward: boolean;
  loading: boolean;
};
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

function aliasHost(url: string) {
  return Platform.OS === "ios" && loopbackLink(url) ? new URL(url).hostname : undefined;
}

export function LocalPreview({
  runnerId,
  workspaceId,
  url: initial,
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
}: Props) {
  const [pageWidth, setPageWidth] = useState<number | null>(null);
  const page = usePreviewNavigation(initial, onVisit);
  const { navigate, submit, location, failure, ready, restart } = page;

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
        submit={submit}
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

function usePreviewNavigation(initial: string, onVisit: Props["onVisit"]) {
  const [url, setUrl] = useState(initial);
  const webKitHost = aliasHost(url);
  const [location, setLocation] = useState({
    url,
    title: "",
    back: false,
    forward: false,
    loading: true,
  });
  const [failure, setFailure] = useState("");
  const [command, send] = useState<{ action: string; id: number; url?: string }>({
    action: "",
    id: 0,
  });
  const [ready, setReady] = useState(false);
  const [attempt, retry] = useState(0);
  const restart = (address: string) => {
    setReady(false);
    setFailure("");
    setUrl(address);
    setLocation({ url: address, title: "", back: false, forward: false, loading: true });
    send({ action: "", id: 0 });
    retry((n) => n + 1);
  };
  const navigate = (
    action: "address" | "back" | "forward" | "reload" | "stop",
    address?: string,
  ) => {
    if (failure) return restart(location.url);
    // Android can wait for response headers before onPageStarted.
    if (action !== "stop")
      setLocation({ ...location, url: address ?? location.url, loading: true });
    send((prev) => ({ action, id: prev.id + 1, ...(address && { url: address }) }));
  };
  const submit = (text: string) => {
    const address = deviceAddress(text);
    if (!address) return Alert.alert("Enter a web address without a username or password.");
    // The WebKit proxy binds its alias to one loopback host for the life of the view.
    if (failure || aliasHost(address) !== webKitHost) return restart(address);
    navigate("address", address);
  };
  const onLocation: Event<PreviewLocation> = ({ nativeEvent: next }) => {
    if (!next.loading) {
      setReady(true);
      onVisit(next.url, next.title);
    }
    setLocation((prev) =>
      prev.url === next.url &&
      prev.title === next.title &&
      prev.back === next.back &&
      prev.forward === next.forward &&
      prev.loading === next.loading
        ? prev
        : next,
    );
  };
  return {
    url,
    webKitHost,
    command,
    navigate,
    submit,
    location,
    loading: location.loading && !failure,
    canGoBack: !failure && location.back,
    canGoForward: !failure && location.forward,
    failure,
    setFailure,
    ready,
    restart,
    attempt,
    onLocation,
  };
}

function PreviewWebView({
  runnerId,
  workspaceId,
  page,
  pageWidth,
  covered,
  connect,
}: Pick<Props, "runnerId" | "workspaceId" | "covered" | "connect"> & {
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
          onLocation={onLocation}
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
      lifetime.current.signal,
      webKitHost,
    ).catch(() => sockets.close(id));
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
