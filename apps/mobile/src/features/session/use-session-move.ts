import { useLayoutEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigation } from "expo-router/react-navigation";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { NativeStackNavigationProp } from "expo-router/native-stack";
import { sessionParams, type SessionRouteParams } from "@/navigation/routes";
import { subscribeSessionMove } from "./session-move";
import type { SessionOwner } from "./session-target";

export function useSessionMove(
  workspaceId: string,
  identity: AgentSessionIdentity,
  owner: SessionOwner | null,
) {
  const navigation =
    useNavigation<NativeStackNavigationProp<{ session: SessionRouteParams }, "session">>();
  const client = useQueryClient();
  const stop = useRef<(() => void) | null>(null);

  // The old record can disappear before the destination record arrives. Keep the
  // subscription for this route until the identity changes or the screen leaves.
  useLayoutEffect(
    () => () => {
      stop.current?.();
      stop.current = null;
    },
    [client, identity, workspaceId],
  );

  useLayoutEffect(() => {
    if (!owner || owner.kind === "none" || stop.current) return;
    stop.current = subscribeSessionMove(client, workspaceId, identity, owner, (next) =>
      navigation.setParams(sessionParams(workspaceId, next)),
    );
  }, [client, identity, navigation, owner, workspaceId]);
}
