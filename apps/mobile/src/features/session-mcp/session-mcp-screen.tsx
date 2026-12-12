import type { SessionMcpNotice } from "@openducktor/contracts";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { Stack, useLocalSearchParams } from "expo-router";
import type { ReactElement } from "react";
import { ScrollView } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useSessionSelector } from "@/features/session/use-session-selector";
import { routeParam } from "@/navigation/route-params";
import { readRouteSessionIdentity } from "@/navigation/session-route-params";
import { Screen, useScreenEndSpace } from "@/ui/screen";
import { EmptyState } from "@/ui/states";
import { ReadOnlySessionMcpBody } from "./session-mcp-readonly-body";

const TITLE = "MCP Servers";

const selectMcpNotices = (
  session: AgentSessionState | null,
): readonly SessionMcpNotice[] | undefined => session?.mcpNotices;

/**
 * The MCP servers of a session, as a work view that the session menu opens, such as Files or
 * Terminals. The route names the workspace and the session.
 */
export function SessionMcpScreen(): ReactElement {
  const params = useLocalSearchParams();
  const workspaceId = routeParam(params["workspaceId"]);
  const parsed = readRouteSessionIdentity(params);
  const identity = parsed.ok ? parsed.identity : null;
  const mcpNotices = useSessionSelector(identity, selectMcpNotices, Object.is);
  const endSpace = useScreenEndSpace(16);
  return (
    <Screen background="grouped">
      <Stack.Screen options={{ title: TITLE }} />
      {identity === null || workspaceId === null ? (
        <EmptyState
          icon="link-off"
          title="Incomplete Link"
          message="It does not name a session. Open MCP Servers again from the session menu."
        />
      ) : (
        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: endSpace }]}>
          <ReadOnlySessionMcpBody session={{ ...identity, workspaceId }} mcpNotices={mcpNotices} />
        </ScrollView>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { padding: theme.space.lg },
}));
