import type { TerminalRef } from "@openducktor/contracts";
import { useStartupTerminalOutput } from "@openducktor/frontend-core/terminals/use-startup-terminal-output";
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useFontScale } from "@/ui/window-metrics";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import {
  IsolatedPageView,
  type IsolatedPageHandle,
} from "@/rich-content/isolated-page/isolated-page-view";
import {
  TERMINAL_PAGE_CHANNEL,
  type TerminalPageInbound,
  type TerminalPageOutbound,
} from "@/rich-content/isolated-page/terminal-page-messages";
import { useAppTheme } from "@/theme/app-theme-context";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";
import { terminalFontSize, terminalPageColors } from "../terminals/terminal-colors";
import { createTerminalOutputSession } from "../terminals/terminal-output-session";
import { TERMINAL_PAGE } from "../terminals/terminal-page";
import { useTerminalBridge } from "../terminals/use-terminal-bridge";
import { useStartupPresentationActions } from "./startup-presentation-context";
import { createStartupOutputReader } from "./startup-output-reading";

export function StartupTerminalOutput({
  attemptId,
  terminal,
}: {
  attemptId: string;
  terminal: TerminalRef;
}): ReactElement {
  const { runnerId, terminalId } = terminal;
  const { controller, transportError } = useStartupTerminalOutput(useTerminalBridge());
  const theme = useAppTheme();
  const fontScale = useFontScale();
  const page = useRef<IsolatedPageHandle<TerminalPageInbound>>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pageReady, setPageReady] = useState(false);
  const [generation, setGeneration] = useState(0);
  const reading = useStartupPresentationActions().outputReading(attemptId, terminalId);
  const [outputText, setOutputText] = useState(reading.text);
  const [initialTextOffset] = useState(() => ({ x: 0, y: reading.textOffset }));
  const { copyText } = useClipboardCopy();
  const session = useMemo(
    () =>
      controller
        ? createTerminalOutputSession({
            terminal: { runnerId, terminalId },
            transport: controller,
            frames: { requestFrame: requestAnimationFrame, cancelFrame: cancelAnimationFrame },
            onNotice: setNotice,
            onCopy: (text) => {
              void copyText(text, {
                copied: "Copied the terminal text.",
                failed: "Could not copy.",
              });
            },
          })
        : null,
    [controller, copyText, runnerId, terminalId],
  );
  useEffect(() => () => session?.dispose(), [session]);
  const post = useCallback((message: TerminalPageInbound) => page.current?.post(message), []);
  const reader = useMemo(
    // oxlint-disable-next-line react-compiler/refs -- the reader posts to the page only in its message handler, never during render
    () => createStartupOutputReader({ reading, post, onText: setOutputText }),
    [post, reading],
  );
  const { terminalPanel, terminalForeground, terminalSelection } = theme.colors;
  const colors = useMemo(
    () => terminalPageColors({ terminalPanel, terminalForeground, terminalSelection }),
    [terminalPanel, terminalForeground, terminalSelection],
  );
  // Theme and text size can change after page admission, so this synchronizes external page state.
  // react-doctor-disable-next-line react-doctor/no-event-handler
  useEffect(() => {
    if (pageReady)
      post({
        type: "terminal_configure",
        colors,
        fontSize: terminalFontSize(fontScale),
        platform: null,
        inputEnabled: false,
        screenReaderMode: false,
        trackViewport: true,
      });
  }, [colors, fontScale, post, pageReady]);
  const receive = useCallback(
    (message: TerminalPageOutbound) => {
      if (message.type === "terminal_ready") session?.attachPage(post);
      else if (!reader.receive(message)) session?.receive(message);
    },
    [reader, post, session],
  );
  const restart = useCallback(() => {
    session?.detachPage();
    reader.reset();
    setPageReady(false);
    setGeneration((value) => value + 1);
  }, [reader, session]);
  return (
    <View style={styles.root}>
      <View style={styles.toolbar}>
        <Text variant="caption1" tone="secondary">
          Live output · read only
        </Text>
        <Button
          label="Copy selection"
          variant="plain"
          size="sm"
          onPress={() => post({ type: "terminal_copy_selection" })}
        />
        <Button
          label="Read output as text"
          variant="plain"
          size="sm"
          onPress={() => post({ type: "terminal_read_output" })}
        />
      </View>
      {outputText !== null ? (
        <ScrollView
          style={styles.textOutput}
          nestedScrollEnabled
          bounces={false}
          alwaysBounceVertical={false}
          overScrollMode="never"
          contentOffset={initialTextOffset}
          onScroll={(event) => {
            reader.scrollText(event.nativeEvent.contentOffset.y);
          }}
          scrollEventThrottle={100}
        >
          <Text variant="monoSmall" selectable>
            {outputText || "No output yet."}
          </Text>
        </ScrollView>
      ) : null}
      <View style={styles.output}>
        {session ? (
          <IsolatedPageView
            key={`${terminalId}:${generation}`}
            ref={page}
            page={TERMINAL_PAGE}
            channel={TERMINAL_PAGE_CHANNEL}
            onReady={() => setPageReady(true)}
            onMessage={receive}
            onFailure={(message) => {
              session.detachPage();
              reader.reset();
              setNotice(message);
            }}
            onRestart={restart}
            scrollEnabled
            style={styles.page}
          />
        ) : null}
      </View>
      {transportError || notice ? (
        <Text variant="caption1" tone="secondary" selectable>
          {transportError ?? notice}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { gap: theme.space.xs },
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.xs,
  },
  output: {
    height: 180,
    overflow: "hidden",
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.terminalPanel,
  },
  page: { flex: 1, backgroundColor: theme.colors.terminalPanel },
  textOutput: { maxHeight: 180 },
}));
