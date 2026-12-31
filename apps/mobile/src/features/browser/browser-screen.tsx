import { deviceAddress, deviceDevPage, deviceDevPages } from "./device-pages";
import { LocalPreview } from "./local-preview";
import { useIsDemo } from "@/host-session/active-session-context";
import { LivePage } from "./live-page";
import {
  startTransition,
  useActionState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { FlatList, Platform, View } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import {
  BROWSER_VIDEO_CAPABILITY,
  browserTabOwnerKey,
  type BrowserTabOwner,
  type BrowserTabSummary,
} from "@openducktor/contracts";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { useHostConnectionState } from "@openducktor/frontend-core/connection/use-host-connection-state";
import {
  browserUnavailable,
  runnerBrowserTabs,
} from "@openducktor/frontend-core/browser/browser-view";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useRunnerSelection, useRunners } from "@openducktor/frontend-core/queries/runners";
import { workspaceProcessesQueryOptions } from "@openducktor/frontend-core/queries/workspace-processes";
import { Screen, useScreenEndSpace } from "@/ui/screen";
import { useWorkOwnerRef } from "@/features/work-owner/use-work-owner-ref";
import type { WorkOwnerRef } from "@/features/work-owner/work-owner-params";
import { useChatOwnerResolution } from "@/features/work-owner/work-owner-context";
import { useTaskOwnerResolution } from "@/features/work-owner/use-task-owner-resolution";
import type { PendingOwnerResolution } from "@/features/work-owner/work-owner-model";
import { ErrorState, LoadingState } from "@/ui/states";
import { Text } from "@/ui/text";
import { TextField } from "@/ui/fields";
import { Button } from "@/ui/button";
import { ListRow, ListSection, SectionHeader, SectionFooter } from "@/ui/surfaces";
import { Callout } from "@/ui/callout";

export function BrowserScreen() {
  const owner = useWorkOwnerRef();
  return (
    <Screen>
      <Stack.Screen options={{ title: "Browser" }} />
      {!owner ? (
        <Text>Open the browser from a task or session.</Text>
      ) : owner.kind === "task" ? (
        <TaskTabs owner={owner} />
      ) : (
        <ChatTabs owner={owner} />
      )}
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
  if (resolution.status !== "ready") return <OwnerProblem state={resolution} retry={retry} />;
  if (!choice.runnerId) return <Text>{choice.reason ?? "Select a runner for this task."}</Text>;
  return <BrowserTabs key={choice.runnerId} runnerId={choice.runnerId} work={owner} />;
}

function ChatTabs({ owner }: { owner: Extract<WorkOwnerRef, { kind: "chat" }> }) {
  const { resolution, retry } = useChatOwnerResolution(owner);
  if (resolution.status !== "ready") return <OwnerProblem state={resolution} retry={retry} />;
  return <BrowserTabs runnerId={owner.runnerId} work={resolution.owner.commentOwner} />;
}

function useTabOpening(runnerId: string, work: BrowserTabOwner, reason: string | null) {
  const host = useHostConnection();
  const demo = useIsDemo();
  const { address } = useLocalSearchParams<{ address?: string }>();
  const opened = useRef(false);
  const initialPage = !demo && address ? deviceDevPage(address) : null;
  const [preview, setPreview] = useState(initialPage);

  const [selected, select] = useState<{ tabId: string; claim: boolean } | null>(null);
  const [openError, dispatch, pending] = useActionState(
    async (_: string | null, address: string) => {
      try {
        const { tabId } = await host.client.browserTabOpen({
          runnerId,
          owner: work,
          tabId: crypto.randomUUID(),
          address: address || null,
          page: "host",
        });
        select({ tabId, claim: true });
        return null;
      } catch (cause) {
        return errorMessage(cause);
      }
    },
    null,
  );
  const openLive = useCallback(
    (address: string) => startTransition(() => dispatch(address)),
    [dispatch],
  );
  useEffect(() => {
    if (!demo || !address || opened.current || reason) return;
    opened.current = true;
    openLive(address);
  }, [address, demo, openLive, reason]);
  const linkError =
    !demo && address && !initialPage
      ? "Open a loopback link without a username or password."
      : null;
  const showTabs = () => {
    setPreview(null);
    select(null);
  };
  return {
    openLive,
    selected,
    select,
    pending,
    openError: openError ?? linkError,
    demo,
    preview,
    setPreview,
    showTabs,
  };
}

function useRunnerTabs(runnerId: string, work: BrowserTabOwner) {
  const host = useHostConnection();
  const runner = useRunners().data?.runners.find((r) => r.runnerId === runnerId);
  const connected = useHostConnectionState() === "connected";
  const reason = !connected
    ? "Reconnecting to server…"
    : runner
      ? browserUnavailable(host, runner)
      : "Waiting for the runner.";
  const store = useMemo(() => runnerBrowserTabs(host, runnerId, false, false), [host, runnerId]);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  useEffect(() => {
    if (reason) return;
    void store.start();
    return () => store.stop();
  }, [reason, store, runner?.instanceId]);
  const key = browserTabOwnerKey(work);
  const tabs = [...snapshot.tabs.values()].filter((tab) => browserTabOwnerKey(tab.owner) === key);
  return { runner, reason, key, tabs, snapshot };
}

function BrowserTabs({ runnerId, work }: { runnerId: string; work: BrowserTabOwner }) {
  const { runner, reason, key, tabs, snapshot } = useRunnerTabs(runnerId, work);
  const { openLive, selected, select, pending, openError, demo, preview, setPreview, showTabs } =
    useTabOpening(runnerId, work, reason);
  const tab = tabs.find((t) => t.tabId === selected?.tabId);
  const local = !demo && tab && deviceDevPage(tab.url);
  if (preview)
    return (
      <>
        <Stack.Screen
          options={{
            title: "On this device",
            headerRight: () =>
              tab ? (
                <Button
                  size="sm"
                  variant="plain"
                  label="Runner tab"
                  accessibilityLabel="Return to the runner tab"
                  onPress={() => setPreview(null)}
                />
              ) : null,
          }}
        />
        {reason ? (
          <View style={{ padding: 16, gap: 12 }}>
            <Callout tone="warning" message={reason} />
            <Button label="Tabs" onPress={showTabs} />
          </View>
        ) : (
          <LocalPreview
            key={runnerId}
            runnerId={runnerId}
            workspaceId={work.workspaceId}
            url={preview}
            runnerName={runner?.displayName ?? "Runner"}
            back={showTabs}
          />
        )}
      </>
    );
  return (
    <>
      <Stack.Screen
        options={{
          title: tab?.title || "Browser",
          headerRight: () =>
            local ? (
              <Button
                size="sm"
                variant="plain"
                label="On device"
                accessibilityLabel="Open on this device"
                disabled={!!reason}
                onPress={() => {
                  select({ tabId: tab.tabId, claim: false });
                  setPreview(local);
                }}
              />
            ) : null,
        }}
      />

      {tab ? (
        <LivePage
          key={tab.tabId}
          tab={tab}
          claim={!!selected?.claim}
          instanceId={runner?.instanceId}
          video={
            Platform.OS === "android" && !!runner?.capabilities.includes(BROWSER_VIDEO_CAPABILITY)
          }
          back={showTabs}
          reason={reason}
          runnerName={runner?.displayName ?? "Runner"}
          engine={snapshot.engine}
        />
      ) : (
        <BrowserList
          runnerId={runnerId}
          ownerKey={key}
          tabs={tabs}
          preview={demo ? undefined : setPreview}
          openLive={openLive}
          choose={(tabId) => select({ tabId, claim: false })}
          failure={reason ?? snapshot.error ?? openError}
          disabled={!!reason || pending}
          runnerName={runner?.displayName ?? "the runner"}
        />
      )}
    </>
  );
}

function BrowserList({
  runnerId,
  ownerKey,
  tabs,
  preview,
  openLive,
  choose,
  failure,
  disabled,
  runnerName,
}: {
  runnerId: string;
  ownerKey: string;
  tabs: BrowserTabSummary[];
  preview: ((url: string) => void) | undefined;
  openLive: (address: string) => void;
  choose: (id: string) => void;
  failure: string | null;
  disabled: boolean;
  runnerName: string;
}) {
  const bottom = useScreenEndSpace(16);
  const [url, setUrl] = useState("");
  const [invalid, setInvalid] = useState(false);
  const submit = (text: string) => {
    if (disabled) return;
    if (!preview) return openLive(text);
    const address = deviceAddress(text);
    if (!address) return setInvalid(true);
    preview(address);
  };
  const processes = useQuery({ ...workspaceProcessesQueryOptions(runnerId), enabled: !disabled });
  const data = useMemo(() => {
    const ports: string[] = [];
    for (const group of processes.data?.groups ?? []) {
      if (!group.owners.some((item) => browserTabOwnerKey(item) === ownerKey)) continue;
      for (const row of group.processes)
        for (const listener of row.listeners)
          if (listener.browser.kind === "link") ports.push(listener.browser.url);
    }
    return deviceDevPages(preview ? tabs : [], ports);
  }, [processes.data, ownerKey, preview, tabs]);
  const renderPort = useCallback(
    ({ item }: { item: string }) => (
      <Button
        style={{ marginHorizontal: 16, alignSelf: "stretch" }}
        variant="outline"
        icon="globe"
        label={item}
        disabled={disabled}
        onPress={() => (preview ?? openLive)(item)}
      />
    ),
    [disabled, preview, openLive],
  );
  return (
    <FlatList
      contentContainerStyle={{
        paddingTop: 12,
        gap: 12,
      }}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      data={data}
      keyExtractor={(port) => port}
      renderItem={renderPort}
      ListHeaderComponent={
        <View style={{ gap: 12 }}>
          <View style={{ paddingHorizontal: 16, gap: 12 }}>
            {failure && <Callout tone="warning" message={failure} />}
            <TextField
              label="Address"
              mono
              value={url}
              onChangeText={(text) => {
                setUrl(text);
                setInvalid(false);
              }}
              onSubmitEditing={({ nativeEvent }) => submit(nativeEvent.text)}
              keyboardType="url"
              returnKeyType="go"
              placeholder="http://localhost:3000"
            />
            {invalid && (
              <Callout
                tone="warning"
                message="Enter a web address without a username or password."
              />
            )}
            {preview && (
              <Button
                label="Open on this device"
                fill
                disabled={disabled || !url.trim()}
                onPress={() => submit(url)}
              />
            )}
            <Button
              label={url.trim() ? "Open on runner" : "New runner tab"}
              icon="plus"
              variant={preview ? "outline" : "filled"}
              fill
              disabled={disabled}
              onPress={() => openLive(url.trim())}
            />
          </View>
          {processes.error && <Callout tone="warning" message={errorMessage(processes.error)} />}
          {data.length > 0 && (
            <SectionHeader title={preview ? "Dev pages on this device" : "Web ports"} first />
          )}
        </View>
      }
      ListFooterComponentStyle={{ paddingBottom: bottom }}
      ListFooterComponent={
        <View style={{ gap: 12 }}>
          {tabs.length ? (
            <ListSection title="Runner tabs" first>
              {tabs.map((item) => (
                <ListRow
                  key={item.tabId}
                  title={item.title || item.url || "Blank page"}
                  subtitle={item.title && item.url !== "about:blank" ? item.url : null}
                  icon={item.createdBy === "agent" ? "bot" : "globe"}
                  accessory="chevron"
                  onPress={() => choose(item.tabId)}
                />
              ))}
            </ListSection>
          ) : (
            !failure && <SectionFooter text="No open tabs on the runner." />
          )}
          {preview && (
            <SectionFooter
              text={`Device pages have their own sign-ins. Runner tabs show the live browser on ${runnerName}.`}
            />
          )}
        </View>
      }
    />
  );
}
