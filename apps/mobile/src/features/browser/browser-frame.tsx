import { useNavigation } from "expo-router";
import { useState, type ReactNode } from "react";
import { TextInput, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { closeScreen } from "@/navigation/close-screen";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { useAppTheme } from "@/theme/app-theme-context";
import { ActionMenu, type ActionMenuItem } from "@/ui/action-menu";
import { Icon } from "@/ui/icon";
import { Button } from "@/ui/button";
import { IconButton } from "@/ui/icon-button";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";

import { modes, type BrowserMode } from "./browser-modes";

export function CloseBrowser() {
  const navigation = useNavigation();
  return (
    <IconButton
      icon="x"
      accessibilityLabel="Close browser"
      onPress={() => closeScreen(navigation)}
    />
  );
}

export function AddressBar({
  url,
  disabled,
  submit,
  action,
  onEdit,
  agentActive,
}: {
  url: string;
  disabled: boolean;
  submit: (value: string) => void;
  action?: ReactNode;
  onEdit?: (() => void) | undefined;
  agentActive?: boolean | undefined;
}) {
  const theme = useAppTheme();
  const [draft, setDraft] = useState("");
  const address = url === "about:blank" ? "" : url;
  const home = !action;
  const display = home ? draft : address;
  // An always-mounted input takes focus on Android when the focused WebView detaches.
  const [focused, setFocused] = useState(false);
  const go = (text: string) => {
    if (!text.trim()) return;
    blurFocusedField();
    submit(text.trim());
  };
  return (
    <View style={[styles.field, focused && styles.focus]}>
      <AddressIcon active={agentActive} />
      {focused ? (
        <TextInput
          style={styles.input}
          accessibilityLabel="Web address"
          value={draft}
          autoFocus
          onChangeText={(text) => {
            setDraft(text);
            onEdit?.();
          }}
          onBlur={() => setFocused(false)}
          editable={!disabled}
          selectTextOnFocus
          placeholder="Enter a web address"
          placeholderTextColor={theme.colors.tertiaryLabel}
          selectionColor={theme.colors.selection}
          cursorColor={theme.colors.tint}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          keyboardType="url"
          returnKeyType="go"
          submitBehavior="submit"
          onSubmitEditing={({ nativeEvent }) => go(nativeEvent.text)}
        />
      ) : (
        <AddressLabel
          display={display}
          disabled={disabled}
          edit={() => {
            setDraft(display);
            setFocused(true);
          }}
        />
      )}
      {home || focused ? (
        <IconButton
          icon="arrow-right"
          variant={home ? "primary" : "plain"}
          accessibilityLabel={home ? "Open address" : "Go"}
          disabled={disabled || !draft.trim()}
          onPress={() => go(draft)}
        />
      ) : (
        action
      )}
    </View>
  );
}

export type BrowserControls = {
  showTabs: () => void;
  newTab: () => void;
  close: () => void;
  switchMode?: (() => void) | undefined;
  returning?: boolean | undefined;
  runnerName: string;
};

type FrameProps = BrowserControls & {
  mode: BrowserMode;
  url: string;
  title?: string | null;
  agentActive?: boolean;
  keyboardOpen?: boolean;
  disabled: boolean;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  navigate: (action: "back" | "forward" | "stop" | "reload") => void;
  submit: (address: string) => void;
  pageWidth: number | null;
  setPageWidth: (width: number | null) => void;
  actions?: ActionMenuItem[];
  selectAction?: (id: string) => void;
  children: ReactNode;
};

function LocationMenu({
  mode,
  runnerName,
  returning,
  switchMode,
  disabled,
}: Pick<FrameProps, "mode" | "runnerName" | "returning" | "switchMode" | "disabled">) {
  const { label } = modes[mode];
  if (!switchMode)
    return (
      <Text variant="subhead" tone="secondary">
        {label}
      </Text>
    );
  const device = mode === "device";
  const items: ActionMenuItem[] = [
    {
      id: "device",
      icon: "globe",
      checked: device,
      title: device ? label : returning ? "Back to device tab" : "Open on this device",
      disabled: !device && disabled && !returning,
    },
    {
      id: "runner",
      icon: "server",
      checked: !device,
      title: device ? (returning ? "Back to workspace" : "Open in workspace") : label,
      detail: runnerName,
      disabled: device && disabled && !returning,
    },
  ];
  return (
    <ActionMenu
      items={items}
      runImmediately
      onSelect={(id) => {
        if (id !== mode) switchMode();
      }}
    >
      <Button
        label={label}
        trailingIcon="chevron-down"
        variant="tinted"
        size="sm"
        accessibilityLabel={label + ", change where to open this page"}
        onPress={blurFocusedField}
      />
    </ActionMenu>
  );
}

const pageWidths = [390, 768, 1280];

export function BrowserFrame({
  mode,
  url,
  title,
  agentActive,
  loading,
  keyboardOpen,
  disabled,
  canGoBack,
  canGoForward,
  navigate,
  submit,
  actions,
  pageWidth,
  setPageWidth,
  selectAction,
  showTabs,
  newTab,
  close,
  runnerName,
  switchMode,
  returning,
  children,
}: FrameProps) {
  const { copyText } = useClipboardCopy();
  const items: ActionMenuItem[] = [
    { id: "link", title: "Copy address", icon: "link", disabled: !url || url === "about:blank" },
    ...(actions ?? []),
    {
      id: "size",
      title: "Page size",
      icon: "monitor",
      disabled,
      submenu: {
        title: "Page size",
        items: () => [
          { id: "fit", title: "Fit screen", checked: pageWidth === null },
          ...pageWidths.map((width) => ({
            id: String(width),
            title: width + " px",
            checked: pageWidth === width,
          })),
        ],
      },
    },
    {
      id: "close",
      title: "Close tab",
      icon: "x",
      destructive: true,
      disabled: mode === "runner" && disabled,
    },
  ];
  return (
    <>
      <View style={styles.top}>
        <IconButton icon="chevron-left" accessibilityLabel="Back to tabs" onPress={showTabs} />
        <AddressBar
          url={url}
          agentActive={agentActive}
          disabled={disabled}
          submit={submit}
          action={
            keyboardOpen ? (
              <IconButton
                icon="keyboard-off"
                accessibilityLabel="Hide keyboard"
                onPress={() => selectAction?.("keyboard")}
              />
            ) : (
              <IconButton
                icon={loading ? "x" : "rotate-cw"}
                size={19}
                accessibilityLabel={loading ? "Stop" : "Reload"}
                disabled={disabled}
                onPress={() => navigate(loading ? "stop" : "reload")}
              />
            )
          }
        />
      </View>
      <View style={styles.page}>{children}</View>
      <View style={styles.bottom}>
        <IconButton
          icon="arrow-left"
          accessibilityLabel="Back"
          disabled={!canGoBack || disabled}
          onPress={() => navigate("back")}
        />
        <IconButton
          icon="arrow-right"
          accessibilityLabel="Forward"
          disabled={!canGoForward || disabled}
          onPress={() => navigate("forward")}
        />
        <View style={styles.center}>
          <LocationMenu
            mode={mode}
            runnerName={runnerName}
            switchMode={switchMode}
            returning={returning}
            disabled={disabled}
          />
        </View>
        <IconButton icon="plus" accessibilityLabel="New tab" onPress={newTab} />
        <ActionMenu
          title={title || "Page actions"}
          items={items}
          runImmediately
          onSelect={(id) => {
            if (id === "close") return close();
            if (id === "link")
              return void copyText(url, {
                copied: "Address copied",
                failed: "Could not copy the address",
              });
            if (id === "fit") return setPageWidth(null);
            const width = pageWidths.find((w) => String(w) === id);
            if (width) return setPageWidth(width);
            selectAction?.(id);
          }}
        >
          <IconButton icon="more" accessibilityLabel="Page actions" onPress={blurFocusedField} />
        </ActionMenu>
      </View>
    </>
  );
}

export function PageOpening({ spin }: { spin: boolean }) {
  return (
    <View style={styles.opening} accessibilityLabel="Opening page" accessibilityRole="progressbar">
      {spin && <LoaderSpinner size={24} />}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  layer: { position: "absolute", inset: 0, backgroundColor: theme.colors.background },
  hidden: { opacity: 0 },
  top: {
    flexDirection: "row",
    alignItems: "center",
    paddingRight: theme.space.md,
    paddingLeft: 2,
    paddingVertical: 6,
    gap: 4,
  },
  field: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.lg,
    paddingLeft: theme.space.md,
    gap: 8,
    paddingRight: 4,
    minHeight: 46,
  },
  focus: { borderColor: theme.colors.tint },
  hitArea: { flex: 1, minWidth: 0, alignSelf: "stretch" },
  address: { flex: 1, justifyContent: "center" },
  input: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
    paddingVertical: 0,
    color: theme.colors.label,
    ...theme.type.callout,
  },
  page: { flex: 1, overflow: "hidden" },
  bottom: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  center: { flex: 1, alignItems: "center" },
  opening: {
    position: "absolute",
    inset: 0,
    backgroundColor: theme.colors.background,
    alignItems: "center",
    justifyContent: "center",
  },
}));

function AddressIcon({ active }: { active: boolean | undefined }) {
  if (!active) return <Icon name="globe" color="secondaryLabel" size={17} />;
  return (
    <View accessible accessibilityLabel="Agent active">
      <Icon name="bot" color="tint" size={17} />
    </View>
  );
}

function AddressLabel({
  display,
  disabled,
  edit,
}: {
  display: string;
  disabled: boolean;
  edit: () => void;
}) {
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={display ? "Edit web address, " + display : "Enter a web address"}
      feedback="none"
      containerStyle={styles.hitArea}
      style={styles.address}
      disabled={disabled}
      onPress={edit}
    >
      <Text variant="callout" numberOfLines={1} tone={display ? "label" : "tertiary"}>
        {display || "Enter a web address"}
      </Text>
    </Touchable>
  );
}

// Flattening this layer when the overlay closes detaches the native browser or video surface.
export function BrowserLayer({
  covered,
  hidden,
  children,
}: {
  covered: boolean;
  hidden?: boolean;
  children: ReactNode;
}) {
  return (
    <View
      collapsable={false}
      pointerEvents={covered ? "none" : "auto"}
      importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
      accessibilityElementsHidden={covered}
      style={[styles.layer, hidden && styles.hidden]}
    >
      {children}
    </View>
  );
}
