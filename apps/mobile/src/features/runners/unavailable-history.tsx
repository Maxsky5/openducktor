import { FlashList } from "@/ui/flash-list";
import { useAppTheme } from "@/theme/app-theme-context";
import { type AgentChatRef, type SessionAddress, formatSessionLink } from "@openducktor/contracts";
import { taskDraftSession } from "@openducktor/frontend-core/sessions/composer/agent-studio-chat-draft";
import {
  sideChatDraftScope,
  useSavedChatDraft,
  type SavedChatDraftScope,
} from "@openducktor/frontend-core/drafts/use-saved-chat-draft";
import {
  draftToSerializedText,
  draftHasMeaningfulContent,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import {
  sideChatAddress,
  type SideChatRow,
  useSideChats,
} from "@openducktor/frontend-core/sessions/side-chats";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { Stack } from "expo-router";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { SessionTarget } from "@/features/session/session-target";
import { sessionAddressOfTarget } from "@/features/session/session-visible-target";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { Button } from "@/ui/button";
import { Screen, useScreenEndSpace } from "@/ui/screen";
import { Text } from "@/ui/text";
import { Callout } from "@/ui/callout";

function SavedDraft(scope: SavedChatDraftScope) {
  const draft = useSavedChatDraft(scope);
  if (!draftHasMeaningfulContent(draft)) return null;
  return (
    <View style={styles.group}>
      <Text variant="headline">Unsent draft</Text>
      <Text selectable>{draftToSerializedText(draft)}</Text>
      {draft.attachments?.map((file) => (
        <Text key={file.id} variant="footnote" tone="secondary">
          {file.name}
        </Text>
      ))}
    </View>
  );
}

function CopySessionLink({ address, title }: { address: SessionAddress; title: string }) {
  const { copyText } = useClipboardCopy();
  return (
    <Button
      label="Copy session link"
      accessibilityLabel={`Copy session link for ${title}`}
      size="sm"
      variant="outline"
      onPress={() =>
        void copyText(formatSessionLink(address), {
          copied: "Session link copied.",
          failed: "The session link was not copied.",
        })
      }
    />
  );
}

function SavedChat({ row }: { row: SideChatRow }) {
  const title = row.title || "Side chat draft";
  return (
    <View style={[styles.group, styles.child]}>
      <Text selectable>{title}</Text>
      <CopySessionLink address={sideChatAddress(row.sideChat)} title={title} />
      <SavedDraft {...sideChatDraftScope(row)} />
    </View>
  );
}

const renderChat = ({ item }: { item: SideChatRow }) => <SavedChat row={item} />;

export function UnavailableHistory({
  target,
  title,
  reason,
  parent,
}: {
  target: SessionTarget;
  title: string | null;
  reason: string;
  parent: AgentChatRef | null;
}) {
  const {
    workspace: { workspaceId },
    owner,
  } = target;
  const theme = useAppTheme();
  const end = useScreenEndSpace(theme.space.xxl);
  const chats = useSideChats({
    parent,
    identity: target.identity,
    hasMessages: false,
    readOnly: true,
    onOpen: () => {},
  });
  const subject =
    owner.kind === "chat" ? workspaceSessionTitle(owner.record) : (title ?? "Session");
  const address = target.readOnly ? null : sessionAddressOfTarget(target);
  const taskId = owner.kind === "task" ? owner.taskId : null;
  const identity =
    owner.kind === "chat"
      ? { workspaceId, workspaceSessionId: owner.record.id }
      : {
          ...taskDraftSession(
            target.identity,
            parent?.kind === "task_session" ? parent.first : undefined,
          ),
          workspaceId,
        };
  return (
    <Screen>
      <Stack.Screen options={{ title: subject, headerTitle: subject, headerRight: () => null }} />
      <FlashList
        data={chats.all}
        keyExtractor={(row) => row.sideChat.id}
        renderItem={renderChat}
        contentContainerStyle={[styles.content, { paddingBottom: end }]}
        ListHeaderComponent={
          <View style={styles.heading}>
            <Text variant="headline" selectable>
              {subject}
            </Text>
            <Callout tone="warning" title="Session history unavailable" message={reason} />
            {address ? <CopySessionLink address={address} title={subject} /> : null}
            <SavedDraft identity={identity} taskId={taskId} />
            {chats.all.length ? <Text variant="headline">Side chats</Text> : null}
          </View>
        }
      />
    </Screen>
  );
}
const styles = StyleSheet.create((theme) => ({
  content: { padding: theme.layout.screenPadding },
  heading: { gap: theme.space.lg },
  child: { marginTop: theme.space.lg },
  group: {
    gap: theme.space.sm,
    padding: theme.space.md,
    borderRadius: theme.radius.md,
    backgroundColor: theme.desktop.card,
  },
}));
