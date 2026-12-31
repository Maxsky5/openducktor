import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useQuery } from "@tanstack/react-query";
import { browserTabOwnerKey, type BrowserTabSummary } from "@openducktor/contracts";
import type { BrowserTabsStore } from "@openducktor/frontend-core/browser/browser-tabs-store";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { workspaceProcessesQueryOptions } from "@openducktor/frontend-core/queries/workspace-processes";
import { Callout } from "@/ui/callout";
import { FlashList } from "@/ui/flash-list";
import { IconButton } from "@/ui/icon-button";
import { KeyboardInsetView } from "@/ui/keyboard-inset-view";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { ListRow, SectionHeader } from "@/ui/surfaces";
import { Text } from "@/ui/text";
import { SegmentedControl } from "@/ui/fields";
import { Button } from "@/ui/button";
import { AddressBar, CloseBrowser } from "./browser-frame";
import { browserOptions, modes, type BrowserMode } from "./browser-modes";
import type { DeviceTab, TabSession } from "./tab-session";
import { deviceAddress, deviceDevPages } from "./device-pages";

type Props = {
  store: BrowserTabsStore;
  selected: TabSession["selected"];
  devices: DeviceTab[];
  runnerId: string;
  ownerKey: string;
  preview: ((url: string) => void) | undefined;
  open: (address: string) => void;
  choose: (id: string) => void;
  chooseDevice: (id: string) => void;
  closeDevice: (id: string) => void;
  closeRunner: (id: string) => void;
  creating: boolean;
  newTab: () => void;
  cancel: () => void;
  failure: string | null;
  pending: boolean;
  disabled: boolean;
};

function OpenPage({ preview, open, disabled }: Pick<Props, "preview" | "open" | "disabled">) {
  const [mode, setMode] = useState<BrowserMode>(preview ? "device" : "runner");
  const [invalid, setInvalid] = useState(false);
  const submit = (text: string) => {
    if (disabled) return;
    if (mode === "runner" || !preview) return open(text);
    const url = deviceAddress(text);
    if (!url) return setInvalid(true);
    preview(url);
  };
  return (
    <View style={styles.form}>
      {preview && (
        <SegmentedControl
          label="Open a page in"
          options={browserOptions}
          value={mode}
          disabled={disabled}
          onChange={(value) => {
            setMode(value);
            setInvalid(false);
          }}
        />
      )}
      <View style={styles.address}>
        <AddressBar
          url=""
          disabled={disabled}
          submit={submit}
          onEdit={invalid ? () => setInvalid(false) : undefined}
        />
      </View>
      <Text variant="footnote" tone={invalid ? "red" : "secondary"} style={styles.hint}>
        {invalid ? "Enter a web address without a username or password." : modes[mode].detail}
      </Text>
      {mode === "runner" && (
        <Button
          label="Open blank tab"
          variant="outline"
          onPress={() => open("")}
          disabled={disabled}
        />
      )}
    </View>
  );
}

function useTabList({ store, ownerKey, runnerId, preview, disabled, devices }: Props) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const processes = useQuery({ ...workspaceProcessesQueryOptions(runnerId), enabled: !disabled });
  const tabs = useMemo(
    () => [...snapshot.tabs.values()].filter((tab) => browserTabOwnerKey(tab.owner) === ownerKey),
    [snapshot.tabs, ownerKey],
  );
  const pages = useMemo(() => {
    const ports: string[] = [];
    for (const group of processes.data?.groups ?? []) {
      if (!group.owners.some((item) => browserTabOwnerKey(item) === ownerKey)) continue;
      for (const row of group.processes)
        for (const listener of row.listeners)
          if (listener.browser.kind === "link") ports.push(listener.browser.url);
    }
    const open = new Set(devices.map((tab) => tab.url));
    return deviceDevPages(preview ? tabs : [], ports).filter((url) => !open.has(url));
  }, [processes.data, ownerKey, preview, tabs, devices]);

  return {
    tabs,
    pages,
    error: snapshot.error ?? (processes.error && errorMessage(processes.error)),
    loading: snapshot.status === "loading",
  };
}

export function BrowserHome(props: Props) {
  const { tabs, pages, error, loading } = useTabList(props);
  const { failure, pending, disabled, devices, creating, newTab, cancel } = props;
  const message = failure ?? error;
  const hasTabs = devices.length > 0 || tabs.length > 0;
  const empty = !hasTabs && !loading;
  return (
    <View style={styles.home} accessibilityViewIsModal>
      <View style={styles.header}>
        {creating ? (
          <IconButton icon="chevron-left" accessibilityLabel="Back" onPress={cancel} />
        ) : (
          <CloseBrowser />
        )}
        <Text variant="title3" weight="semibold" style={styles.title} accessibilityRole="header">
          {creating ? "New tab" : "Browser"}
        </Text>
        {pending ? (
          <LoaderSpinner size={18} />
        ) : (
          !creating && (
            <IconButton
              icon="plus"
              variant="primary"
              accessibilityLabel="New tab"
              onPress={newTab}
            />
          )
        )}
      </View>
      <KeyboardInsetView style={styles.content} followFrames={false}>
        {creating && (
          <OpenPage preview={props.preview} open={props.open} disabled={disabled || pending} />
        )}
        {message && (
          <View style={styles.warning}>
            <Callout tone="warning" message={message} />
          </View>
        )}
        {creating || empty ? (
          <ScrollView keyboardShouldPersistTaps="handled">
            {!creating && !message && (
              <Text variant="callout" tone="secondary" style={styles.empty}>
                No open tabs
              </Text>
            )}
            <Shortcuts pages={pages} browser={props} />
          </ScrollView>
        ) : (
          <TabList browser={props} tabs={tabs} pages={pages} />
        )}
      </KeyboardInsetView>
    </View>
  );
}

function Shortcuts({ pages, browser }: { pages: string[]; browser: Props }) {
  const { preview, open, pending, disabled } = browser;
  if (!pages.length) return null;
  return (
    <>
      <SectionHeader first title={preview ? "Open on this device" : "Dev servers"} />
      {pages.map((url) => (
        <ListRow
          key={url}
          title={displayAddress(url)}
          icon="globe"
          accessory="chevron"
          disabled={disabled || pending}
          onPress={() => (preview ?? open)(url)}
        />
      ))}
    </>
  );
}

function displayAddress(url: string) {
  return url.replace(/^http:\/\//, "").replace(/\/$/, "");
}

function TabList({
  browser,
  tabs,
  pages,
}: {
  browser: Props;
  tabs: BrowserTabSummary[];
  pages: string[];
}) {
  const { devices, selected, choose, chooseDevice, closeDevice, closeRunner, pending, disabled } =
    browser;
  const renderTab = useCallback(
    ({ item }: { item: BrowserTabSummary }) => (
      <TabRow
        id={item.tabId}
        title={item.title}
        url={item.url}
        icon={item.createdBy === "agent" ? "bot" : "server"}
        selected={selected?.kind === "runner" && item.tabId === selected.id}
        open={choose}
        close={closeRunner}
        pending={pending}
        disabled={disabled}
      />
    ),
    [selected, choose, closeRunner, pending, disabled],
  );
  return (
    <FlashList
      data={tabs}
      keyboardShouldPersistTaps="handled"
      keyExtractor={(item) => item.tabId}
      ListHeaderComponent={
        <>
          {devices.length > 0 && <SectionHeader first title="This device" />}
          {devices.map((item) => (
            <TabRow
              key={item.id}
              id={item.id}
              title={item.title}
              url={item.url}
              icon="globe"
              selected={selected?.kind === "device" && selected.id === item.id}
              open={chooseDevice}
              close={closeDevice}
              pending={pending}
            />
          ))}
          {tabs.length > 0 && <SectionHeader first={!devices.length} title="Workspace" />}
        </>
      }
      renderItem={renderTab}
      ListFooterComponent={<Shortcuts pages={pages} browser={browser} />}
    />
  );
}

function TabRow({
  id,
  title,
  url,
  icon,
  selected,
  pending,
  disabled,
  open,
  close,
}: {
  id: string;
  title: string | null;
  url: string;
  icon: "bot" | "server" | "globe";
  selected: boolean;
  pending: boolean;
  disabled?: boolean;
  open: (id: string) => void;
  close: (id: string) => void;
}) {
  const address = url === "about:blank" ? "" : displayAddress(url);
  const name = title || address || "Blank tab";
  return (
    <View style={styles.row}>
      <View style={styles.content}>
        <ListRow
          title={name}
          titleLines={1}
          subtitle={title && address ? address : null}
          icon={icon}
          accessory="none"
          selected={selected}
          disabled={pending}
          onPress={() => open(id)}
        />
      </View>
      <IconButton
        icon="x"
        accessibilityLabel={"Close tab, " + name}
        size={16}
        color="secondaryLabel"
        disabled={disabled || pending}
        onPress={() => close(id)}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  home: { position: "absolute", inset: 0, backgroundColor: theme.colors.background },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 2,
    paddingRight: 16,
    height: 58,
    gap: 6,
  },
  title: { flex: 1 },
  empty: { textAlign: "center", paddingVertical: 28 },
  content: { flex: 1 },
  form: { paddingHorizontal: 16, gap: 12, paddingVertical: 8 },
  address: { flexDirection: "row" },
  hint: { minHeight: theme.type.footnote.lineHeight * 2 },
  warning: { paddingHorizontal: 16 },
  row: { flexDirection: "row", alignItems: "center", paddingRight: 6 },
}));
