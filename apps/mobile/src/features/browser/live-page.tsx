import type { ActionMenuItem } from "@/ui/action-menu";
import { BrowserFrame, PageOpening, type BrowserControls } from "./browser-frame";
import { useShownAfter } from "@/ui/use-shown-after";
import { Callout } from "@/ui/callout";
import { KeyboardInsetView } from "@/ui/keyboard-inset-view";

import { StyleSheet } from "react-native-unistyles";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { Prompt, Download } from "./browser-prompts";
import { useCallback, useState } from "react";
import { FlatList, ScrollView, View, Alert, Platform } from "react-native";
import { requireNativeModule } from "expo";
import { useSharedValue, type SharedValue } from "react-native-reanimated";
import { BrowserVideo, type VideoLayout } from "./browser-video";
import * as Clipboard from "expo-clipboard";
import type {
  BrowserEngineState,
  BrowserDownload,
  BrowserTabSummary,
  RunnerSummary,
} from "@openducktor/contracts";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { livePageStatus } from "@openducktor/frontend-core/browser/browser-view";
import { useLiveView } from "./use-live-view";
import { useScreenInView } from "@/navigation/use-screen-in-view";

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
function browserVideoDecoder(surface: number, layout: SharedValue<VideoLayout | null>) {
  if (!decoder) return undefined;
  return {
    ready: surface !== 0,
    layout: (rect: VideoLayout) => layout.set(rect),
    decode: (id: number, bytes: Uint8Array) => decoder.decode(surface, id, bytes),
  };
}

const page = defineIsolatedPage("browser", require("../../../assets/pages/browser.html"));
const notify = (message: string) => Alert.alert(message);
export function LivePage({
  tab,
  claim,
  showTabs,
  newTab,
  close,
  switchMode,
  returning,
  covered,
  reason,
  engine,
  runnerName,
  instanceId,
  video,
}: BrowserControls & {
  tab: BrowserTabSummary;
  claim: boolean;
  covered: boolean;
  reason: string | null;
  engine: BrowserEngineState | null;
  video: boolean;
  instanceId: RunnerSummary["instanceId"] | undefined;
}) {
  const { runnerId, tabId } = tab;
  const ref = { runnerId, tabId };
  const host = useHostConnection();
  const client = host.client;
  const screen = useScreenInView();

  const { copyText } = useClipboardCopy();
  const [surface, setSurface] = useState(0);
  const layout = useSharedValue<VideoLayout | null>(null);
  const { handle, session, ...live } = useLiveView({
    host,
    video: video ? browserVideoDecoder(surface, layout) : undefined,
    tab,
    instanceId,
    reason,
    claim,
    screen: screen && !covered,
    copy: (text) => void copyText(text, { copied: "Text copied", failed: "Could not copy text" }),
    notify,
  });
  const run = (action: Promise<unknown>) => {
    live.setFailure("");
    void action.catch(live.report);
  };
  const status = livePageStatus(
    tab,
    engine,
    reason,
    live.pageFailure ?? live.failure,
    !live.hasPicture,
    runnerName,
  );
  const retry = () => {
    if (status?.retry === "start") run(client.browserTabStart(ref));
    else if (status?.retry === "reload")
      run(client.browserTabNavigate({ ...ref, navigation: { kind: "reload" } }));
    else live.retry();
  };
  const actions = pageActions(tab, live.accepts, live.typing, !!reason);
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
      case "keyboard":
        return live.keyboard(!live.typing);
    }
  };
  return (
    <BrowserFrame
      mode="runner"
      url={tab.url}
      title={tab.title}
      agentActive={tab.agentActive}
      keyboardOpen={live.typing}
      runnerName={runnerName}
      disabled={!!reason}
      loading={tab.loading}
      canGoBack={tab.canGoBack}
      canGoForward={tab.canGoForward}
      navigate={(kind) => run(client.browserTabNavigate({ ...ref, navigation: { kind } }))}
      submit={(address) =>
        run(client.browserTabNavigate({ ...ref, navigation: { kind: "address", address } }))
      }
      pageWidth={tab.viewport?.width ?? null}
      setPageWidth={(width) =>
        run(live.setViewport(width === null ? null : { width, height: null }))
      }
      actions={actions}
      selectAction={selectAction}
      close={() => run(client.browserTabClose(ref).then(close))}
      showTabs={showTabs}
      newTab={newTab}
      switchMode={switchMode}
      returning={returning}
    >
      <View
        style={{ flex: 1, overflow: "hidden" }}
        onLayout={(event) => live.setBounds(event.nativeEvent.layout)}
      >
        <KeyboardInsetView style={{ flex: 1 }} followFrames={false}>
          {video && live.pageFailure === null && (
            <BrowserVideo
              layout={layout}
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
        <PageNotices tab={tab} report={live.report} />
        <PageStatus status={status} reason={reason} live={tab.live} engine={engine} retry={retry} />
      </View>
    </BrowserFrame>
  );
}

const styles = StyleSheet.create((theme) => ({
  notices: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    maxHeight: "70%",
    paddingTop: 12,
    backgroundColor: theme.colors.surface,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
}));

function pageActions(tab: BrowserTabSummary, accepts: boolean, typing: boolean, disabled: boolean) {
  const actions: ActionMenuItem[] = [
    {
      id: "copy",
      title: "Copy selection",
      detail: "Hold and drag to select",
      icon: "copy",
      disabled: !accepts,
    },
    { id: "paste", title: "Paste", icon: "clipboard-paste", disabled: !accepts },
  ];
  if (tab.createdBy === "user")
    actions.push({
      id: "share",
      title: tab.shared ? "Stop sharing" : "Share with agents",
      icon: "bot",
      disabled,
    });
  actions.push({
    id: "keyboard",
    title: typing ? "Hide keyboard" : "Show keyboard",
    icon: typing ? "keyboard-off" : "keyboard",
    disabled: !accepts,
  });
  return actions;
}

function PageNotices({ tab, report }: { tab: BrowserTabSummary; report: (error: Error) => void }) {
  const { runnerId, tabId } = tab;
  const renderDownload = useCallback(
    ({ item }: { item: BrowserDownload }) => <Download runnerId={runnerId} download={item} />,
    [runnerId],
  );
  if (!tab.prompts.length && !tab.downloads.length) return null;
  return (
    <View style={styles.notices}>
      {tab.prompts.map((prompt) => (
        <Prompt
          key={prompt.promptId}
          prompt={prompt}
          tabId={tabId}
          runnerId={runnerId}
          report={report}
        />
      ))}
      {tab.downloads.length > 0 && (
        <FlatList
          style={{ flexGrow: 0 }}
          data={tab.downloads}
          keyboardShouldPersistTaps="handled"
          keyExtractor={(item) => item.downloadId}
          renderItem={renderDownload}
        />
      )}
    </View>
  );
}

function PageStatus({
  status,
  reason,
  live,
  engine,
  retry,
}: {
  status: ReturnType<typeof livePageStatus>;
  reason: string | null;
  live: boolean;
  engine: BrowserEngineState | null;
  retry: () => void;
}) {
  const opening =
    !!status && !status.retry && !reason && (live || !engine || engine.kind === "ready");
  const spin = useShownAfter(opening, 180);
  if (opening) return <PageOpening spin={spin} />;
  if (!status) return null;
  return (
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
  );
}
