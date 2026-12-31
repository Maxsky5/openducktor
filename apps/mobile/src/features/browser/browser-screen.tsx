import { useSafeAreaInsets } from "react-native-safe-area-context";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { useIsDemo } from "@/host-session/active-session-context";
import {
  useCallback,
  useReducer,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { BackHandler, Platform, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useFocusEffect } from "expo-router/react-navigation";
import {
  BROWSER_VIDEO_CAPABILITY,
  browserTabOwnerKey,
  type BrowserTabOwner,
} from "@openducktor/contracts";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { useHostConnectionState } from "@openducktor/frontend-core/connection/use-host-connection-state";
import {
  browserUnavailable,
  runnerBrowserTabs,
} from "@openducktor/frontend-core/browser/browser-view";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useRunnerSelection, useRunners } from "@openducktor/frontend-core/queries/runners";
import { Screen, ScreenTopChrome } from "@/ui/screen";
import { useWorkOwnerRef } from "@/features/work-owner/use-work-owner-ref";
import type { WorkOwnerRef } from "@/features/work-owner/work-owner-params";
import { useChatOwnerResolution } from "@/features/work-owner/work-owner-context";
import { useTaskOwnerResolution } from "@/features/work-owner/use-task-owner-resolution";
import type { PendingOwnerResolution } from "@/features/work-owner/work-owner-model";
import { ErrorState, LoadingState } from "@/ui/states";
import { Text } from "@/ui/text";

import { BrowserHome } from "./browser-home";
import { BrowserLayer, CloseBrowser } from "./browser-frame";
import { LivePage } from "./live-page";
import { changeTabs, deviceTab, startTabs } from "./tab-session";
import { LocalPreview, usePreviewConnections } from "./local-preview";
import { deviceDevPage } from "./device-pages";

export function BrowserScreen() {
  const owner = useWorkOwnerRef();
  const { top, bottom } = useSafeAreaInsets();
  return (
    <Screen inlineHeader>
      <View style={{ flex: 1, paddingTop: top, paddingBottom: bottom }}>
        <ScreenTopChrome />
        <View style={{ flex: 1 }}>
          {!owner ? (
            <>
              <CloseBrowser />
              <Text>Open the browser from a task or session.</Text>
            </>
          ) : owner.kind === "task" ? (
            <TaskTabs owner={owner} />
          ) : (
            <ChatTabs owner={owner} />
          )}
        </View>
      </View>
    </Screen>
  );
}

function OwnerProblem({ state, retry }: { state: PendingOwnerResolution; retry: () => void }) {
  return state.status === "loading" ? (
    <LoadingState label={state.label} />
  ) : (
    <ErrorState
      title={state.title}
      message={state.message}
      onRetry={state.canRetry ? retry : undefined}
    />
  );
}

// The page must stay mounted with its last picture when a checkout goes offline.
function TaskTabs({ owner }: { owner: Extract<WorkOwnerRef, { kind: "task" }> }) {
  const { resolution, retry, workspace } = useTaskOwnerResolution(owner);
  const choice = useRunnerSelection(
    workspace,
    resolution.status === "ready" ? resolution.owner.task : null,
  );
  if (resolution.status !== "ready")
    return (
      <>
        <CloseBrowser />
        <OwnerProblem state={resolution} retry={retry} />
      </>
    );
  if (!choice.runnerId)
    return (
      <>
        <CloseBrowser />
        <Text>{choice.reason ?? "Select a runner for this task."}</Text>
      </>
    );
  return (
    <BrowserTabs
      key={choice.runnerId + browserTabOwnerKey(owner)}
      runnerId={choice.runnerId}
      work={owner}
    />
  );
}

function ChatTabs({ owner }: { owner: Extract<WorkOwnerRef, { kind: "chat" }> }) {
  const { resolution, retry } = useChatOwnerResolution(owner);
  if (resolution.status !== "ready")
    return (
      <>
        <CloseBrowser />
        <OwnerProblem state={resolution} retry={retry} />
      </>
    );
  return (
    <BrowserTabs
      key={owner.runnerId + browserTabOwnerKey(resolution.owner.commentOwner)}
      runnerId={owner.runnerId}
      work={resolution.owner.commentOwner}
    />
  );
}

type TabScope = { runnerId: string; work: BrowserTabOwner };
function useBrowserPages({ runnerId, work }: TabScope, reason: string | null) {
  const host = useHostConnection();
  const demo = useIsDemo();
  const { address } = useLocalSearchParams<{ address?: string }>();
  const initial = useMemo(
    () => (!demo && address ? deviceDevPage(address) : null),
    [address, demo],
  );
  const [state, dispatch] = useReducer(changeTabs, initial, startTabs);
  const [error, setError] = useState<string | null>(() =>
    !demo && address && !initial ? "Open a loopback link without a username or password." : null,
  );
  const [pending, setPending] = useState(false);
  const opening = useRef(false);
  const move = useCallback((change: Parameters<typeof changeTabs>[1]) => {
    blurFocusedField();
    setError(null);
    dispatch(change);
  }, []);
  const select = (id: string) =>
    move({ type: "select", selection: { kind: "runner", id, claim: false } });
  const preview = (url: string, returnTo?: string) =>
    move({ type: "open", tab: deviceTab(url, returnTo) });
  const close = (kind: "runner" | "device", id: string) => move({ type: "close", kind, id });
  const closeWorkspaceTab = async (id: string) => {
    try {
      await host.client.browserTabClose({ runnerId, tabId: id });
      close("runner", id);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };
  const open = async (value: string, fromDevice?: string) => {
    if (opening.current || reason) return;
    opening.current = true;
    setPending(true);
    setError(null);
    try {
      const { tabId } = await host.client.browserTabOpen({
        runnerId,
        owner: work,
        tabId: crypto.randomUUID(),
        address: value || null,
        page: "host",
      });
      move({ type: "workspaceOpened", id: tabId, fromDevice });
    } catch (cause) {
      setError(errorMessage(cause));
    }
    opening.current = false;
    setPending(false);
  };
  const openDemoLink = useEffectEvent(open);
  const opened = useRef(false);
  useEffect(() => {
    if (!demo || !address || opened.current || reason) return;
    opened.current = true;
    void openDemoLink(address);
  }, [address, demo, reason]);

  return {
    ...state,
    error,
    pending,
    demo,
    select,
    preview,
    open,
    close,
    closeWorkspaceTab,
    showTabs: useCallback(() => move({ type: "list" }), [move]),
    newTab: () => move({ type: "new" }),
    cancel: useCallback(() => move({ type: "cancel" }), [move]),
    selectDevice: (id: string) => move({ type: "select", selection: { kind: "device", id } }),
    visit: (id: string, url: string, title: string) => dispatch({ type: "visit", id, url, title }),
  };
}

function useRunnerBrowser({ runnerId, work }: TabScope) {
  const host = useHostConnection();
  const runner = useRunners().data?.runners.find((r) => r.runnerId === runnerId);
  const connected = useHostConnectionState() === "connected";
  const reason = !connected
    ? "Reconnecting to server…"
    : runner
      ? browserUnavailable(host, runner)
      : "Waiting for the runner.";
  const runnerName = runner?.displayName ?? "the runner";
  const store = useMemo(() => runnerBrowserTabs(host, runnerId, false, false), [host, runnerId]);
  useEffect(() => {
    if (reason) return;
    void store.start();
    return () => store.stop();
  }, [reason, store, runner?.instanceId]);
  const ownerKey = browserTabOwnerKey(work);
  const pages = useBrowserPages({ runnerId, work }, reason);
  const { selected, devices } = pages;
  const device = devices.find((item) => item.id === selected?.id && selected.kind === "device");
  const id = selected?.kind === "runner" ? selected.id : device?.returnTo;
  const tab = useSyncExternalStore(store.subscribe, () => {
    const current = id && store.getSnapshot().tabs.get(id);
    return current && browserTabOwnerKey(current.owner) === ownerKey ? current : null;
  });
  const engine = useSyncExternalStore(store.subscribe, () =>
    selected?.kind === "runner" && !tab?.live ? store.getSnapshot().engine : null,
  );
  const video =
    Platform.OS === "android" && !!runner?.capabilities.includes(BROWSER_VIDEO_CAPABILITY);
  return {
    pages,
    device,
    tab,
    engine,
    runnerName,
    ownerKey,
    reason,
    store,
    video,
    instanceId: runner?.instanceId,
  };
}

function useBrowserBack(back: (() => void) | undefined) {
  useFocusEffect(
    useCallback(() => {
      if (!back) return;
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        back();
        return true;
      });
      return () => subscription.remove();
    }, [back]),
  );
}

function BrowserTabs(scope: TabScope) {
  const browser = useRunnerBrowser(scope);
  const { pages, tab, device, reason } = browser;
  const { selected, screen, creating, devices } = pages;
  const reading = screen === "page" && (!!device || !!tab);
  const showing = reading && !creating;
  useBrowserBack(creating ? pages.cancel : reading ? pages.showTabs : undefined);
  const connect = usePreviewConnections(scope.runnerId, devices.length > 0 && !reason);
  return (
    <>
      {tab && <WorkspacePage browser={browser} covered={!showing || !!device} />}
      {devices.map((item) => (
        <LocalPreview
          key={item.id}
          covered={!showing || device !== item}
          url={item.initial}
          onVisit={(url, title) => pages.visit(item.id, url, title)}
          connect={connect}
          runnerId={scope.runnerId}
          workspaceId={scope.work.workspaceId}
          reason={reason}
          runnerName={browser.runnerName}
          showTabs={pages.showTabs}
          newTab={pages.newTab}
          close={() => pages.close("device", item.id)}
          returnToTab={device === item && tab ? () => pages.select(tab.tabId) : undefined}
          openRunner={(address) => pages.open(address, item.id)}
          pending={pages.pending}
          error={device === item ? pages.error : null}
        />
      ))}
      {!showing && (
        <BrowserHome
          store={browser.store}
          selected={selected}
          devices={devices}
          runnerId={scope.runnerId}
          ownerKey={browser.ownerKey}
          preview={pages.demo ? undefined : pages.preview}
          open={pages.open}
          choose={pages.select}
          chooseDevice={pages.selectDevice}
          closeDevice={(id) => pages.close("device", id)}
          closeRunner={pages.closeWorkspaceTab}
          failure={reason ?? pages.error}
          pending={pages.pending}
          disabled={!!reason}
          creating={creating}
          newTab={pages.newTab}
          cancel={pages.cancel}
        />
      )}
    </>
  );
}

function WorkspacePage({
  browser,
  covered,
}: {
  browser: ReturnType<typeof useRunnerBrowser>;
  covered: boolean;
}) {
  const { pages, tab, reason, engine, runnerName, video, instanceId } = browser;
  if (!tab) return null;
  const local = !pages.demo && deviceDevPage(tab.url);
  const existing = pages.devices.find(
    (d) => d.returnTo === tab.tabId && d.url === (local || tab.url),
  );
  const preview = existing
    ? () => pages.selectDevice(existing.id)
    : local
      ? () => pages.preview(local, tab.tabId)
      : undefined;
  return (
    <BrowserLayer covered={covered}>
      <LivePage
        key={tab.tabId}
        tab={tab}
        claim={pages.selected?.kind === "runner" && pages.selected.claim}
        instanceId={instanceId}
        video={video}
        showTabs={pages.showTabs}
        newTab={pages.newTab}
        covered={covered}
        close={() => pages.close("runner", tab.tabId)}
        returning={!!existing}
        switchMode={preview}
        reason={reason}
        runnerName={runnerName}
        engine={engine}
      />
    </BrowserLayer>
  );
}
