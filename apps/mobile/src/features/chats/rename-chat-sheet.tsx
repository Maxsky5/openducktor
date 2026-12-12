import { WORKSPACE_SESSION_MANUAL_TITLE_LIMIT } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  isOutcomeUnknown,
  RESULT_UNKNOWN_TITLE,
} from "@openducktor/frontend-core/lib/command-outcome";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useMountedRef } from "@openducktor/frontend-core/lib/use-mounted-ref";
import { sideChatTitle } from "@openducktor/frontend-core/sessions/side-chat-model";
import {
  useSideChatInventory,
  useSideChatTitle,
} from "@openducktor/frontend-core/sessions/side-chats";
import {
  canSaveSessionRename,
  RENAME_CHAT_TEXT,
  useRenameWorkspaceSession,
  workspaceSessionRenameInitialTitle,
} from "@openducktor/frontend-core/workspace-sessions/workspace-session-rename";
import { useNavigation } from "expo-router";
import { type ReactElement, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useCommandGate } from "@/host-session/active-session-context";
import { SheetFrame } from "@/navigation/sheet-frame";
import { Button } from "@/ui/button";
import { TextField } from "@/ui/fields";
import { Callout } from "@/ui/callout";
import { type SheetFieldFocus, useSheetFieldFocus } from "@/ui/use-sheet-field-focus";
import type { ChatSheetParams, RenameChatParams, RenameSideChatParams } from "./chat-sheet-params";
import { ChatSheetStateScreen } from "./chat-sheet-states";
import { useChatRecord } from "./use-chat-record";
import { closeScreen } from "@/navigation/close-screen";

const SIDE_CHAT_TITLE = "Rename side chat";

function useRenameSuccess(message: string) {
  const navigation = useNavigation();
  const { feedback } = useClientConnection();
  const mounted = useMountedRef();
  return () => {
    feedback.show("success", message);
    if (mounted.current) closeScreen(navigation);
  };
}

function RenameChatForm({
  kind,
  initialTitle,
  placeholder,
  isPending,
  error,
  onSave,
  focus,
}: {
  kind: "workspace" | "side_chat";
  initialTitle: string;
  placeholder: string;
  isPending: boolean;
  error: Error | null;
  onSave: (name: string) => void;
  focus: SheetFieldFocus;
}): ReactElement {
  const navigation = useNavigation();
  const [draft, setDraft] = useState(initialTitle);
  const sideChat = kind === "side_chat";
  const canSave = canSaveSessionRename({ kind, initialTitle, draft, isPending });
  const gate = useCommandGate();
  // The return key sends the rename too, so it follows the command gate like Save.
  const save = () => {
    if (canSave && gate.open) onSave(draft.trim());
  };
  const unknown = isOutcomeUnknown(error);
  return (
    <SheetFrame
      title={sideChat ? SIDE_CHAT_TITLE : RENAME_CHAT_TEXT.title}
      subtitle={sideChat ? undefined : RENAME_CHAT_TEXT.description}
      closable={!isPending}
    >
      <View style={styles.body}>
        <TextField
          label={RENAME_CHAT_TEXT.nameLabel}
          value={draft}
          onChangeText={setDraft}
          maxLength={WORKSPACE_SESSION_MANUAL_TITLE_LIMIT}
          placeholder={placeholder}
          inputRef={focus.ref}
          autoFocus={focus.autoFocus}
          selectTextOnFocus
          autoCorrect={false}
          clearButtonMode="while-editing"
          returnKeyType="done"
          onSubmitEditing={save}
          editable={!isPending}
          error={error && !unknown ? errorMessage(error) : null}
        />
        {unknown ? (
          <Callout tone="warning" title={RESULT_UNKNOWN_TITLE} message={errorMessage(error)} />
        ) : null}
        <View style={styles.actions}>
          <Button
            label="Cancel"
            variant="outline"
            size="lg"
            fill
            style={styles.action}
            disabled={isPending}
            onPress={() => closeScreen(navigation)}
          />
          <Button
            label={RENAME_CHAT_TEXT.save}
            icon="save"
            size="lg"
            fill
            style={styles.action}
            command
            loading={isPending}
            disabled={!canSave}
            onPress={save}
          />
        </View>
      </View>
    </SheetFrame>
  );
}

function RenameChatRead({ params }: { params: ChatSheetParams }): ReactElement {
  const read = useChatRecord(params.workspaceId, params.sessionId);
  const rename = useRenameWorkspaceSession({
    ...params,
    onRenamed: useRenameSuccess("Session renamed."),
  });
  // The route owns the focus, so a form that shows after the chat read still gets it.
  const focus = useSheetFieldFocus();
  if (read.status === "ready") {
    return (
      <RenameChatForm
        kind="workspace"
        initialTitle={workspaceSessionRenameInitialTitle(read.record)}
        placeholder={read.record.generatedTitle ?? "Untitled session"}
        focus={focus}
        isPending={rename.isPending}
        error={rename.error}
        onSave={rename.mutate}
      />
    );
  }
  return <ChatSheetStateScreen title={RENAME_CHAT_TEXT.title} read={read} />;
}

function RenameSideChatRead({ params }: { params: RenameSideChatParams }): ReactElement {
  const inventory = useSideChatInventory(params);
  const chat = inventory.sideChats.find((item) => item.id === params.sideChatId);
  const title = useSideChatTitle(chat);
  const onRenamed = useRenameSuccess("Side chat renamed.");
  const focus = useSheetFieldFocus();
  if (!chat && inventory.supported && !inventory.ready && !inventory.error)
    return <ChatSheetStateScreen title={SIDE_CHAT_TITLE} read={{ status: "loading" }} />;
  if (!chat || !title.available)
    return (
      <ChatSheetStateScreen
        title={SIDE_CHAT_TITLE}
        read={{
          status: "missing",
          reason: inventory.error?.message ?? "This side chat is no longer available for renaming.",
        }}
      />
    );
  return (
    <RenameChatForm
      kind="side_chat"
      initialTitle={sideChatTitle(chat)}
      placeholder="Side chat"
      focus={focus}
      isPending={title.isPending}
      error={title.error}
      onSave={(name) => {
        // The form shows the mutation error and keeps the draft for correction.
        void title.rename(name).then(onRenamed, () => {});
      }}
    />
  );
}

export function RenameChatSheet({ params }: { params: RenameChatParams | null }): ReactElement {
  if (!params)
    return <ChatSheetStateScreen title={RENAME_CHAT_TEXT.title} read={{ status: "invalid" }} />;
  if ("sideChatId" in params) return <RenameSideChatRead key={params.sideChatId} params={params} />;
  return <RenameChatRead params={params} />;
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.lg },
  actions: { flexDirection: "row", gap: theme.space.md },
  action: { flex: 1, flexBasis: 0, minWidth: 0 },
}));
