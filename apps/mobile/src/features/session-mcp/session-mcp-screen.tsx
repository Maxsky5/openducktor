import type { SessionMcpNotice } from "@openducktor/contracts";
import { workspaceListQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { useQuery } from "@tanstack/react-query";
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
  const workspaces = useQuery(workspaceListQueryOptions());
  const workspace = workspaces.data?.find((entry) => entry.workspaceId === workspaceId) ?? null;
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
      ) : workspace === null ? null : (
        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: endSpace }]}>
          <ReadOnlySessionMcpBody
            workspace={{ workspaceId: workspace.workspaceId, repoPath: workspace.repoPath }}
            session={{ ...identity, repoPath: workspace.repoPath }}
            mcpNotices={mcpNotices}
          />
        </ScrollView>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { padding: theme.space.lg },
}));
