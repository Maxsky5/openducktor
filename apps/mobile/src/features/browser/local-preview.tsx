import { requireNativeModule, requireNativeView } from "expo";
import { useLayoutEffect, useRef, useState } from "react";
import { Platform, View, type ViewProps, type NativeSyntheticEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { useRemoteSession } from "@/host-session/active-session-context";
import { IconButton } from "@/ui/icon-button";
import { Callout } from "@/ui/callout";
import { Text } from "@/ui/text";
import { loopbackLink } from "@openducktor/frontend-core/browser/browser-links";
import { connectPreview } from "./preview-connection";

type Event<T> = (event: NativeSyntheticEvent<T>) => void;
const Browser = requireNativeView<
  ViewProps & {
    source: { url: string; profile: string; loopback: string };
    onConnection: Event<{ id: string }>;
    onFailure: Event<{ message: string }>;
    onLocation: Event<{ url: string; back: boolean; forward: boolean }>;
    command: { action: string; id: number };
  }
>("OpenDucktorPreview");
const sockets = requireNativeModule<{
  read(id: string, count: number, exact: boolean): Promise<Uint8Array | null>;
  write(id: string, data: Uint8Array): Promise<void>;
  close(id: string): void;
}>("OpenDucktorPreview");

export function LocalPreview({
  runnerId,
  workspaceId,
  url,
  back,
  runnerName,
}: {
  runnerId: string;
  workspaceId: string;
  url: string;
  back: () => void;
  runnerName: string;
}) {
  const host = useHostConnection();
  const server = useRemoteSession().host.endpoint;
  const webKitHost = Platform.OS === "ios" && loopbackLink(url) ? new URL(url).hostname : undefined;
  const [location, setLocation] = useState({ url, back: false, forward: false });
  const [failure, setFailure] = useState("");
  const [command, send] = useState({ action: "", id: 0 });
  const [attempt, retry] = useState(0);
  const lifetime = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const current = new AbortController();
    lifetime.current = current;
    return () => {
      current.abort();
      lifetime.current = null;
    };
  }, [attempt]);
  const { bottom } = useSafeAreaInsets();
  const navigate = (action: string) => send((prev) => ({ action, id: prev.id + 1 }));
  return (
    <View style={{ flex: 1, paddingBottom: bottom }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 12 }}>
        <IconButton icon="layers" accessibilityLabel="Tabs" onPress={back} />
        <IconButton
          icon="arrow-left"
          accessibilityLabel="Back"
          disabled={!location.back}
          onPress={() => navigate("back")}
        />
        <IconButton
          icon="arrow-right"
          accessibilityLabel="Forward"
          disabled={!location.forward}
          onPress={() => navigate("forward")}
        />
        <Text style={{ flex: 1 }} numberOfLines={1} variant="footnote">
          {location.url}
        </Text>
        <IconButton
          icon="rotate-cw"
          accessibilityLabel="Reload"
          onPress={() => {
            if (failure) {
              setFailure("");
              retry((n) => n + 1);
            } else navigate("reload");
          }}
        />
      </View>
      {failure ? (
        <Callout tone="warning" message={runnerName + " · " + failure} />
      ) : (
        <Browser
          style={{ flex: 1 }}
          key={attempt}
          source={{
            url,
            loopback: webKitHost ?? "",
            profile: JSON.stringify([server, runnerId, workspaceId]),
          }}
          command={command}
          onLocation={(event) => setLocation(event.nativeEvent)}
          onFailure={(event) => {
            lifetime.current?.abort();
            setFailure(event.nativeEvent.message);
          }}
          onConnection={(event) => {
            const { id } = event.nativeEvent;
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
          }}
        />
      )}
    </View>
  );
}
