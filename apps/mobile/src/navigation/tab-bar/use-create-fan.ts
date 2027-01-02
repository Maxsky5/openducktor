import { hasTaskBoard } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { useCallback, useState } from "react";
import {
  type SharedValue,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { useOpenNewChat } from "@/features/new-chat/use-open-workspace-chat";
import { haptics } from "@/ui/haptics";

const OPEN = { duration: 180, dampingRatio: 0.72 } as const;
const CLOSE = { duration: 160 } as const;

export type CreateFanState = {
  /** 0 while closed, 1 while open. A spring past 1 makes the actions pop. */
  progress: SharedValue<number>;
  open: boolean;
  /** True while the fan shows, also while it closes. */
  menuMounted: boolean;
  /** True for No project, which creates only sessions. `toggle` then opens one and no fan. */
  createsSession: boolean;
  close: () => void;
  toggle: () => void;
};

/** The open state of the create fan of the tab bar or the rail, with its spring. */
export const useCreateFan = (): CreateFanState => {
  const { selectedWorkspace } = useMobileWorkspaces();
  const openNewChat = useOpenNewChat();
  const sessionWorkspaceId =
    selectedWorkspace && !hasTaskBoard(selectedWorkspace) ? selectedWorkspace.workspaceId : null;
  const reducedMotion = useReducedMotion();
  const progress = useSharedValue(0);
  const [open, setOpen] = useState(false);
  const [menuMounted, setMenuMounted] = useState(false);
  const close = useCallback(() => {
    setOpen(false);
    progress.set(
      withTiming(0, CLOSE, (finished) => {
        if (finished) scheduleOnRN(setMenuMounted, false);
      }),
    );
  }, [progress]);
  const toggle = useCallback(() => {
    if (open) {
      close();
      return;
    }
    haptics.light();
    if (sessionWorkspaceId) {
      openNewChat(sessionWorkspaceId);
      return;
    }
    setMenuMounted(true);
    setOpen(true);
    progress.set(reducedMotion ? withTiming(1, CLOSE) : withSpring(1, OPEN));
  }, [close, open, openNewChat, progress, reducedMotion, sessionWorkspaceId]);
  return {
    progress,
    open,
    menuMounted,
    createsSession: sessionWorkspaceId !== null,
    close,
    toggle,
  };
};
