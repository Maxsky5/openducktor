import { formatSessionLink } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  isOutcomeUnknown,
  RESULT_UNKNOWN_TITLE,
} from "@openducktor/frontend-core/lib/command-outcome";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { isSubagentChat } from "@openducktor/frontend-core/queries/subagents";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import {
  addSideChatToDraft,
  sideChatAddress,
  useSideChatTitle,
} from "@openducktor/frontend-core/sessions/side-chats";
import { SIDE_CHAT_MENTION } from "@openducktor/frontend-core/workspace-sessions/workspace-session-menu";
import { Stack, useRouter } from "expo-router";
import { type ReactElement, useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { InlineStackHeader } from "@/navigation/inline-stack-header";
import { routes } from "@/navigation/routes";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { ActionMenu } from "@/ui/action-menu";
import { RuntimeIcon } from "@/ui/brand-icons";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { IconButton } from "@/ui/icon-button";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { Text } from "@/ui/text";
import { useAnnounce } from "@/ui/use-announce";
import { useChildNavigation } from "../child-navigation";
import { ChildRunDetailsSheet } from "../panels/child-run-details-sheet";
import { useSessionSubagents } from "../panels/session-subagents-sheet";
import { useSessionTarget } from "../session-target";
import { type SideChatAction, sideChatMenuItems } from "./session-header-menus";

export function SessionChildHeader({
  title,
  fullScreen,
  parentReadOnly,
}: {
  title: string;
  fullScreen: boolean;
  parentReadOnly: boolean;
}): ReactElement {
  const { identity, runtimeProfileId, sideChat } = useSessionTarget();
  const { top } = useSafeAreaInsets();
  const router = useRouter();
  const naming = useSideChatTitle(sideChat);
  const progress = naming.isPending ? "Regenerating side chat name" : null;
  useAnnounce(progress);
  const { close } = useChildNavigation();
  const { drafts, feedback } = useClientConnection();
  const { copyText } = useClipboardCopy();
  const profiles = useHostRuntimeProfiles(identity.runnerId);
  const profile = resolveSessionProfileBadge({
    runtimeKind: identity.runtimeKind,
    runtimeProfileId,
    profiles,
  });
  const [showRuns, setShowRuns] = useState(false);
  // Only a side chat has a menu with Subagents.
  const subagents = useSessionSubagents(sideChat !== undefined);
  const items = sideChatMenuItems(sideChat, parentReadOnly, naming, subagents.menuDetail);
  const select = (id: SideChatAction) => {
    if (!sideChat) return;
    if (id === "rename") {
      router.push(routes.renameSideChat(sideChat.parent.workspaceId, sideChat.id));
      return;
    }
    if (id === "regenerate") {
      void naming.regenerate().then(
        () => feedback.show("success", "Side chat renamed"),
        (cause: unknown) => {
          const unknown = isOutcomeUnknown(cause);
          feedback.show(
            unknown ? "warning" : "error",
            unknown ? RESULT_UNKNOWN_TITLE : "Could not rename side chat",
            {
              description: errorMessage(cause),
            },
          );
        },
      );
      return;
    }
    if (id === "subagents") {
      subagents.openSheet();
      return;
    }
    if (id === "copy") {
      void copyText(formatSessionLink(sideChatAddress(sideChat)), {
        copied: "Session link copied",
        failed: "Could not copy session link",
      });
      return;
    }
    void addSideChatToDraft(sideChat, drafts.chat).catch((cause: unknown) => {
      feedback.show("error", SIDE_CHAT_MENTION.error, {
        description: errorMessage(cause),
      });
    });
  };
  const managed = sideChat && isSubagentChat(sideChat);
  const iosChild = Platform.OS === "ios" && fullScreen && managed;
  const headerTitle = () => (
    <View
      style={[styles.title, iosChild && styles.withRunDetails]}
      accessible
      accessibilityRole="header"
      accessibilityLabel={[title, profile.ariaLabel, progress].filter(Boolean).join(", ")}
      accessibilityState={{ busy: naming.isPending }}
      accessibilityLiveRegion={naming.isPending ? "polite" : "none"}
    >
      <RuntimeIcon runtimeKind={identity.runtimeKind} size={18} />
      <Text variant="callout" weight="semibold" style={styles.name} numberOfLines={1}>
        {title}
      </Text>
      {naming.isPending ? <LoaderSpinner size={16} /> : null}
    </View>
  );
  const menuTitle = managed ? "Session" : "Side chat";
  // The child shares the route. A native iOS pop clears the header before we can cancel it.
  const headerLeft = () =>
    iosChild ? (
      <IconButton icon="chevron-left" size={26} accessibilityLabel="Back" onPress={close} />
    ) : null;
  const headerRight = () =>
    sideChat ? (
      <View style={styles.actions}>
        {managed && (
          <IconButton
            icon="list-checks"
            accessibilityLabel="Run details"
            onPress={() => {
              blurFocusedField();
              setShowRuns(true);
            }}
          />
        )}
        <ActionMenu
          title={menuTitle}
          items={items}
          onSelect={select}
          onOpenChange={subagents.onMenuOpenChange}
        >
          <IconButton icon="more" accessibilityLabel={`${menuTitle} actions`} onPress={() => {}} />
        </ActionMenu>
      </View>
    ) : null;
  return (
    <>
      {!fullScreen ? (
        // The Android bar of the parent stays in its pane, so this pane reaches the status bar.
        <View style={[styles.bar, Platform.OS === "android" && { marginTop: top }]}>
          {headerTitle()}
          {headerRight()}
          <IconButton icon="x" accessibilityLabel="Close" onPress={close} />
        </View>
      ) : Platform.OS === "android" ? (
        <InlineStackHeader title={headerTitle()} right={headerRight()} onBack={close} />
      ) : (
        <Stack.Screen
          options={{ title, headerLeft, headerTitle, headerRight, gestureEnabled: !iosChild }}
        />
      )}
      {managed && (
        <ChildRunDetailsSheet
          chat={sideChat}
          visible={showRuns}
          onClose={() => setShowRuns(false)}
        />
      )}
      {subagents.sheet}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: "row", alignItems: "center" },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.space.md,
    minHeight: theme.touchTarget,
    borderBottomWidth: theme.hairline,
    borderBottomColor: theme.desktop.border,
  },
  // iOS centers the title. Leave room for the second button on the trailing side.
  withRunDetails: { marginEnd: theme.touchTarget },
  title: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: theme.space.sm },
  name: { flexShrink: 1 },
}));
