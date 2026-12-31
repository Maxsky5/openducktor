import { ActionMenu, type ActionMenuItem } from "@/ui/action-menu";
import { IconButton } from "@/ui/icon-button";
import { Callout } from "@/ui/callout";
import { KeyboardInsetView } from "@/ui/keyboard-inset-view";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { Prompt, Download } from "./browser-prompts";
import { useCallback, useEffect, useState } from "react";
import { FlatList, ScrollView, View, Alert, Platform } from "react-native";
import { requireNativeModule } from "expo";
import { BrowserVideo } from "./browser-video";
import * as Clipboard from "expo-clipboard";
import type {
  BrowserEngineState,
  BrowserDownload,
  BrowserTabSummary,
  BrowserNavigation,
  RunnerSummary,
} from "@openducktor/contracts";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { livePageStatus } from "@openducktor/frontend-core/browser/browser-view";
import { useLiveView } from "./use-live-view";
import { useScreenInView } from "@/navigation/use-screen-in-view";
import { Text } from "@/ui/text";
import { TextField } from "@/ui/fields";
import { Button } from "@/ui/button";
import { IsolatedPageView } from "@/rich-content/isolated-page/isolated-page-view";
import { defineIsolatedPage } from "@/rich-content/isolated-page/page-asset";
import { browserPageChannel } from "@/rich-content/isolated-page/browser-messages";

const decoder =
  Platform.OS === "android"
    ? requireNativeModule<{
        decode(tag: number, id: number, bytes: Uint8Array): Promise<void>;
      }>("OpenDucktorVideo")
    : null;
function browserVideoDecoder(surface: number) {
  if (!decoder) return undefined;
  return {
    ready: surface !== 0,
    decode: (id: number, bytes: Uint8Array) => decoder.decode(surface, id, bytes),
  };
}

const page = defineIsolatedPage("browser", require("../../../assets/pages/browser.html"));
const notify = (message: string) => Alert.alert(message);
export function LivePage({
  tab,
  claim,
  back,
  reason,
  engine,
  runnerName,
  instanceId,
  video,
}: {
  tab: BrowserTabSummary;
  claim: boolean;
  back: () => void;
  reason: string | null;
  engine: BrowserEngineState | null;
  runnerName: string;
  video: boolean;
  instanceId: RunnerSummary["instanceId"] | undefined;
}) {
  const { runnerId, tabId } = tab;
  const ref = { runnerId, tabId };
  const host = useHostConnection();
  const client = host.client;
  const screen = useScreenInView();
  const { bottom } = useSafeAreaInsets();
  const { copyText } = useClipboardCopy();
  const [surface, setSurface] = useState(0);
  const { handle, session, ...live } = useLiveView({
    host,
    video: video ? browserVideoDecoder(surface) : undefined,
    tab,
    instanceId,
    reason,
    claim,
    screen,
    copy: (text) => void copyText(text, { copied: "Text copied", failed: "Could not copy text" }),
    notify,
  });
  const renderDownload = useCallback(
    ({ item }: { item: BrowserDownload }) => <Download runnerId={runnerId} download={item} />,
    [runnerId],
  );
  const run = (action: Promise<unknown>) => {
    live.setFailure("");
    void action.catch(live.report);
  };
  const status = livePageStatus(
    tab,
    engine,
    reason,
    live.pageFailure ?? live.failure,
    !live.accepts,
    runnerName,
  );
  const retry = () => {
    if (status?.retry === "start") run(client.browserTabStart(ref));
    else if (status?.retry === "reload")
      run(client.browserTabNavigate({ ...ref, navigation: { kind: "reload" } }));
    else live.retry();
  };
  return (
    <View style={{ flex: 1, paddingBottom: bottom }}>
      <PageToolbar
        tab={tab}
        back={back}
        reason={reason}
        run={run}
        keyboard={live.keyboard}
        typing={live.typing}
        setViewport={live.setViewport}
        session={session}
      />
      {tab.agentActive && (
        <Text style={{ paddingHorizontal: 12 }} variant="footnote" tone="tint">
          Agent active
        </Text>
      )}
      {tab.prompts.map((prompt) => (
        <Prompt
          key={prompt.promptId}
          prompt={prompt}
          tabId={tabId}
          runnerId={runnerId}
          report={live.report}
        />
      ))}
      {tab.downloads.length > 0 && (
        <FlatList
          style={{ flexGrow: 0, maxHeight: "25%" }}
          data={tab.downloads}
          keyboardShouldPersistTaps="handled"
          keyExtractor={(item) => item.downloadId}
          renderItem={renderDownload}
        />
      )}
      <View
        style={{ flex: 1, overflow: "hidden" }}
        onLayout={(event) => live.setBounds(event.nativeEvent.layout)}
      >
        <KeyboardInsetView style={{ flex: 1 }} followFrames={false}>
          {video && live.pageFailure === null && (
            <BrowserVideo
              layout={live.layout}
              onSurface={setSurface}
              onPicture={live.onPicture}
              onFailure={live.onFailure}
            />
          )}
          {live.pageFailure === null && (
            <IsolatedPageView
              key={live.pageKey}
              ref={handle}
              keyboardInput
              page={page}
              channel={browserPageChannel}
              style={{ flex: 1 }}
              onReady={live.onReady}
              onFailure={live.onFailure}
              onRestart={live.onRestart}
              onMessage={live.onMessage}
            />
          )}
        </KeyboardInsetView>
        {/* Keep the page area stable while the first picture replaces the opening message. */}
        {status && (
          <ScrollView
            style={{ position: "absolute", top: 0, left: 0, right: 0, maxHeight: "100%" }}
            contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 8 }}
            keyboardShouldPersistTaps="handled"
          >
            <Callout
              size="sm"
              tone={status.retry || reason ? "warning" : "info"}
              message={status.message}
              action={
                status.retry ? (
                  <Button label="Retry" size="sm" variant="outline" onPress={retry} />
                ) : undefined
              }
            />
          </ScrollView>
        )}
      </View>
    </View>
  );
}

function PageToolbar({
  tab,
  reason,
  back,
  run,
  keyboard,
  typing,
  setViewport,
  session,
}: {
  tab: BrowserTabSummary;
  reason: string | null;
  back: () => void;
  run: (operation: Promise<unknown>) => void;
  typing: boolean;
} & Pick<ReturnType<typeof useLiveView>, "keyboard" | "session" | "setViewport">) {
  const ref = { runnerId: tab.runnerId, tabId: tab.tabId };
  const client = useHostConnection().client;
  const [address, setAddress] = useState(tab.url);
  useEffect(() => setAddress(tab.url), [tab.url]);
  const navigate = (navigation: BrowserNavigation) =>
    run(client.browserTabNavigate({ ...ref, navigation }));
  const actions: ActionMenuItem[] = [
    { id: "copy", title: "Copy", icon: "copy" },
    { id: "paste", title: "Paste", icon: "clipboard-paste" },
  ];
  if (tab.createdBy === "user")
    actions.push({
      id: "share",
      title: tab.shared ? "Stop sharing" : "Share with agents",
      icon: "bot",
      disabled: !!reason,
    });
  actions.push({
    id: "close",
    title: "Close tab",
    icon: "x",
    destructive: true,
    disabled: !!reason,
  });
  const selectAction = (id: string) => {
    const view = session.current;
    switch (id) {
      case "copy":
        return view?.send({ type: "copy", cut: false });
      case "paste":
        return run(
          Clipboard.getStringAsync().then((text) => view?.send({ type: "insert_text", text })),
        );
      case "share":
        return run(client.browserTabSetShared({ ...ref, shared: !tab.shared }));
      case "close":
        return run(client.browserTabClose(ref).then(back));
    }
  };
  return (
    <View style={{ paddingHorizontal: 12 }}>
      <TextField
        label="Address"
        editable={tab.live && !reason}
        mono
        keyboardType="url"
        returnKeyType="go"
        value={address}
        onChangeText={setAddress}
        onSubmitEditing={({ nativeEvent }) =>
          navigate({ kind: "address", address: nativeEvent.text })
        }
      />
      <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4 }}>
        <IconButton icon="layers" accessibilityLabel="Tabs" onPress={back} />
        <IconButton
          icon="arrow-left"
          accessibilityLabel="Back"
          disabled={!tab.canGoBack || !!reason}
          onPress={() => navigate({ kind: "back" })}
        />
        <IconButton
          icon="arrow-right"
          accessibilityLabel="Forward"
          disabled={!tab.canGoForward || !!reason}
          onPress={() => navigate({ kind: "forward" })}
        />
        <IconButton
          icon={tab.loading ? "x" : "rotate-cw"}
          accessibilityLabel={tab.loading ? "Stop" : "Reload"}
          disabled={!!reason}
          onPress={() => navigate(tab.loading ? { kind: "stop" } : { kind: "reload" })}
        />
        <ActionMenu
          title="Page size"
          items={[
            { id: "fit", title: "Fit panel", checked: tab.viewport === null },
            ...[390, 768, 1280].map((width) => ({
              id: String(width),
              title: `${width} px`,
              checked: tab.viewport?.width === width && tab.viewport.height === null,
            })),
          ]}
          onSelect={(id) =>
            run(setViewport(id === "fit" ? null : { width: Number(id), height: null }))
          }
        >
          <IconButton
            icon="monitor"
            accessibilityLabel="Page size"
            disabled={!!reason}
            onPress={() => {}}
          />
        </ActionMenu>
        <IconButton
          icon={typing ? "keyboard-off" : "keyboard"}
          accessibilityLabel={typing ? "Hide keyboard" : "Show keyboard"}
          disabled={!!reason}
          onPress={() => keyboard(!typing)}
        />
        <ActionMenu title="Tab actions" items={actions} onSelect={selectAction}>
          <IconButton icon="more" accessibilityLabel="Tab actions" onPress={() => {}} />
        </ActionMenu>
      </View>
    </View>
  );
}
