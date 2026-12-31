import { useEffectEvent, useLayoutEffect, useState } from "react";
import { loopbackLink } from "@openducktor/frontend-core/browser/browser-links";

export type PreviewLocation = {
  url: string;
  title: string;
  back: boolean;
  forward: boolean;
  loading: boolean;
};
export function usePreviewNavigation(committed: string, connected: boolean, webKit: boolean) {
  const aliasHost = (address: string) =>
    webKit && loopbackLink(address) ? new URL(address).hostname : undefined;
  const [url, setUrl] = useState(committed);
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
  // A new native view has an empty history. Never replay a command from the old view.
  const suspend = useEffectEvent(() => restart(committed));
  useLayoutEffect(() => {
    if (!connected) suspend();
  }, [connected]);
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
  const submit = (address: string) => {
    // The WebKit proxy binds its alias to one loopback host for the life of the view.
    if (failure || aliasHost(address) !== webKitHost) return restart(address);
    navigate("address", address);
  };
  const onLocation = (next: PreviewLocation) => {
    if (!next.loading) setReady(true);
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
