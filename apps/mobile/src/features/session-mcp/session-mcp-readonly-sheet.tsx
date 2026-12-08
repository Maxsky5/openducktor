import type { SessionMcpNotice, WorkspaceRef } from "@openducktor/contracts";
import type { SessionRef } from "@openducktor/core";
import { useSessionMcpCapability } from "@openducktor/frontend-core/session-mcp/session-mcp-capabilities";
import {
  SESSION_MCP_CONNECTION_STATE_LABEL,
  SESSION_MCP_READ_ONLY_NOTE,
} from "@openducktor/frontend-core/session-mcp/session-mcp-overrides";
import { useReadOnlySessionMcp } from "@openducktor/frontend-core/session-mcp/session-mcp-queries";
import { type ReactElement, useState } from "react";
import { View } from "react-native";
import { useCommandGate } from "@/host-session/active-session-context";
import { useAppTheme } from "@/theme/app-theme-context";
import { touchSlop } from "@/theme/tokens";
import { Badge } from "@/ui/badge";
import { Callout } from "@/ui/callout";
import { Icon } from "@/ui/icon";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { SessionMcpQueryBody } from "./session-mcp-query-body";
import {
  MCP_CONNECTION_STATE_TONE,
  resolveMobileMcpLockText,
  sessionMcpStyles as styles,
} from "./session-mcp-styles";

function ReadOnlySessionMcpSheet({
  visible,
  onClose,
  workspace,
  session,
  mcpNotices,
}: {
  visible: boolean;
  onClose: () => void;
  workspace: WorkspaceRef;
  session: SessionRef;
  mcpNotices?: readonly SessionMcpNotice[] | undefined;
}): ReactElement {
  const gate = useCommandGate();
  const { supportsMcpStatus, liveQuery, staticQuery } = useReadOnlySessionMcp({
    workspace,
    session,
    enabled: visible && gate.open,
  });

  const liveData = liveQuery.data;
  const staticServers = staticQuery.data?.servers ?? [];

  return (
    <InPlaceSheet
      visible={visible}
      title="MCP servers"
      onClose={onClose}
      footer={
        <Text variant="footnote" tone="secondary" style={styles.footerNote}>
          {SESSION_MCP_READ_ONLY_NOTE}
        </Text>
      }
    >
      <View style={styles.sheetBody}>
        {mcpNotices && mcpNotices.length > 0 ? (
          <View style={styles.list}>
            {mcpNotices.map((notice) => (
              <Callout
                key={`${notice.serverName}:${notice.reason}`}
                tone="warning"
                title={notice.serverName}
                message={notice.reason}
              />
            ))}
          </View>
        ) : null}

        {!gate.open ? (
          <Callout
            tone="warning"
            title="Not connected"
            message="Reconnect to the host to inspect live MCP servers."
          />
        ) : supportsMcpStatus ? (
          <SessionMcpQueryBody
            isPending={liveQuery.isPending}
            isError={liveQuery.isError}
            error={liveQuery.error}
            onRetry={() => {
              void liveQuery.refetch();
            }}
            loadingLabel="Loading live MCP servers"
            errorTitle="Live MCP servers did not load"
            note={null}
            isEmpty={liveData?.availability === "live" && liveData.servers.length === 0}
            emptyMessage="This runtime reported no user MCP servers for this session."
          >
            {liveData?.availability === "not_live" ? (
              <Callout
                tone="info"
                title="Session is not active"
                message="Live MCP status is unavailable while this session is not running. Reopen the session to inspect its live runtime servers."
              />
            ) : (
              <View style={styles.list}>
                {(liveData?.servers ?? []).map((server) => {
                  const effectiveState = server.hiddenForSession ? "disabled" : server.state;
                  return (
                    <View key={server.name} style={styles.row}>
                      <View style={styles.rowMain}>
                        <View style={styles.rowHeader}>
                          <Text
                            variant="subhead"
                            weight="medium"
                            numberOfLines={1}
                            style={styles.rowName}
                          >
                            {server.name}
                          </Text>
                        </View>
                        {server.error && !server.hiddenForSession ? (
                          <Text variant="footnote" tone="red">
                            {server.error}
                          </Text>
                        ) : null}
                      </View>
                      <Badge
                        label={SESSION_MCP_CONNECTION_STATE_LABEL[effectiveState]}
                        tone={MCP_CONNECTION_STATE_TONE[effectiveState]}
                      />
                    </View>
                  );
                })}
              </View>
            )}
          </SessionMcpQueryBody>
        ) : (
          <SessionMcpQueryBody
            isPending={staticQuery.isPending}
            isError={staticQuery.isError}
            error={staticQuery.error}
            onRetry={() => {
              void staticQuery.refetch();
            }}
            loadingLabel="Loading configured MCP servers"
            errorTitle="MCP servers did not load"
            note={null}
            isEmpty={staticServers.length === 0}
            emptyMessage="No MCP servers are configured for this runtime."
          >
            <View style={styles.list}>
              {staticServers.map((option) => {
                const lockText = resolveMobileMcpLockText(option);
                return (
                  <View key={option.name} style={styles.row}>
                    <View style={styles.rowMain}>
                      <Text variant="subhead" weight="medium" numberOfLines={1}>
                        {option.name}
                      </Text>
                      {lockText ? (
                        <Text variant="footnote" tone="secondary">
                          {lockText}
                        </Text>
                      ) : null}
                    </View>
                    <Badge
                      label={option.defaultEnabled ? "Enabled" : "Disabled"}
                      tone={option.defaultEnabled ? "success" : "neutral"}
                    />
                  </View>
                );
              })}
            </View>
          </SessionMcpQueryBody>
        )}
      </View>
    </InPlaceSheet>
  );
}

/** Quiet composer button + read-only live sheet for active started sessions. */
export function ActiveSessionMcpButton({
  workspace,
  session,
  mcpNotices,
}: {
  workspace: WorkspaceRef;
  session: SessionRef;
  mcpNotices?: readonly SessionMcpNotice[] | undefined;
}): ReactElement | null {
  const supported = useSessionMcpCapability();
  const theme = useAppTheme();
  const [open, setOpen] = useState(false);

  if (!supported) return null;

  const hasNotices = (mcpNotices?.length ?? 0) > 0;

  return (
    <>
      <Touchable
        feedback="opacity"
        onPress={() => {
          blurFocusedField();
          setOpen(true);
        }}
        hitSlop={touchSlop(28)}
        accessibilityRole="button"
        accessibilityLabel={hasNotices ? "MCP servers, has notices" : "MCP servers"}
        accessibilityHint="Inspect live MCP servers for this session."
        style={styles.composerTrigger}
      >
        <Icon name="cable" size={14} colorValue={theme.desktop.mutedForeground} />
        {hasNotices ? <View style={styles.noticeDot} /> : null}
      </Touchable>
      <ReadOnlySessionMcpSheet
        visible={open}
        onClose={() => setOpen(false)}
        workspace={workspace}
        session={session}
        mcpNotices={mcpNotices}
      />
    </>
  );
}
