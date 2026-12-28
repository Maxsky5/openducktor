import { useCallback, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import type { SessionNavigationTarget } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import { buildSessionNavigationHref } from "@/features/session-navigation/sessions-route";

export function useForkNavigation(ownerKey: string, visible = true) {
  const navigate = useNavigate();
  const location = useLocation();
  const active = useSessionViewActive() && visible;
  const current = useRef({ active: false, revision: 0 });
  const key = JSON.stringify([location.key, ownerKey]);
  useLayoutEffect(() => {
    void key;
    const state = current.current;
    state.active = active;
    // A new owner, a hidden view, or an unmount ends every navigation that started before it.
    return () => {
      state.revision += 1;
    };
  }, [key, active]);
  return useCallback(() => {
    const revision = current.current.revision;
    return (target: SessionNavigationTarget, workspaceId: string) => {
      if (!current.current.active || current.current.revision !== revision) return false;
      void navigate(buildSessionNavigationHref(target), {
        state:
          target.kind === "task_session"
            ? {
                notificationTarget: {
                  type: "agent_session",
                  workspaceId,
                  taskId: target.taskId,
                  session: target.identity,
                },
              }
            : undefined,
      });
      return true;
    };
  }, [navigate]);
}
