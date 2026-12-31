import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { SessionNavigationEntry } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { findWorkspaceSessionStartupAttempt } from "@openducktor/frontend-core/sessions/startup/startup-navigation";
import { useNavigation } from "expo-router";
import { CommonActions } from "expo-router/react-navigation";
import { useMemo, useRef, useState } from "react";
import { type NativeScrollEvent, type NativeSyntheticEvent, Platform } from "react-native";
import { dropSessionPreloadAction, SESSION_SCREEN } from "@/navigation/android-task-stack";
import { findAncestorStack } from "@/navigation/pushed-screens";
import { createListMotion } from "./list-motion";
import { sessionPreloadParams } from "./session-list-model";

/**
 * Mounts the session screen of a row on Android while the finger is still down. The detached
 * screen starts no runtime and sends no command, but it can run cached reads. The tap then only
 * attaches it, so the slide starts at once. A touch that scrolls, swipes, or holds the row removes
 * the screen again. A touch that stops a moving list opens nothing, so it mounts nothing.
 */
export const useSessionPreload = () => {
  const navigation = useNavigation();
  const { startupAttempts } = useClientConnection();
  const [listMotion] = useState(createListMotion);
  const preloaded = useRef(false);
  return useMemo(
    () => ({
      onPressIn: (entry: SessionNavigationEntry): void => {
        if (Platform.OS !== "android" || listMotion.isMoving() || !navigation.isFocused()) return;
        const params = sessionPreloadParams(entry);
        if (!params) return;
        // A session that starts opens with its startup attempt, through `openChat`.
        if (
          entry.context.kind === "workspace" &&
          findWorkspaceSessionStartupAttempt(
            startupAttempts.getSnapshot(),
            params.workspaceId,
            entry.context.session.id,
          )
        ) {
          return;
        }
        preloaded.current = true;
        findAncestorStack(navigation, SESSION_SCREEN).dispatchSync(
          CommonActions.preload(SESSION_SCREEN, params),
        );
      },
      onPressCancel: (): void => {
        if (!preloaded.current) return;
        preloaded.current = false;
        findAncestorStack(navigation, SESSION_SCREEN).dispatchSync(dropSessionPreloadAction);
      },
      isListMoving: listMotion.isMoving,
      onListDragStart: listMotion.dragStarted,
      onListDragEnd: (event: NativeSyntheticEvent<NativeScrollEvent>): void =>
        listMotion.dragEnded(event.nativeEvent.velocity?.y ?? 0),
      onListMomentumEnd: listMotion.momentumEnded,
    }),
    [listMotion, navigation, startupAttempts],
  );
};
