import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import {
  REMOTE_SIDE_CHATS_CAPABILITY,
  type WorkspaceRecord,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { workspaceSessionArchivePreviewQueryOptions } from "@openducktor/frontend-core/queries/workspace-session-archive";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import {
  type ArchiveWorkspaceSessionInput,
  useArchiveWorkspaceSession,
} from "@openducktor/frontend-core/workspace-sessions/use-archive-workspace-session";
import {
  ARCHIVE_CHAT_TEXT,
  isSessionFolderChat,
  needsArchivePreview,
  type SessionFolderArchivePlan,
  sessionFolderArchivePlan,
} from "@openducktor/frontend-core/workspace-sessions/workspace-session-archive-plan";
import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { type ReactElement, useState } from "react";
import { View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { useFontScale } from "@/ui/window-metrics";
import { SheetFrame } from "@/navigation/sheet-frame";
import { useAppTheme } from "@/theme/app-theme-context";
import { RuntimeIcon } from "@/ui/brand-icons";
import { Button } from "@/ui/button";
import { SwitchCard } from "@/ui/switch-card";
import { Icon } from "@/ui/icon";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { Callout } from "@/ui/callout";
import { Text } from "@/ui/text";
import {
  type ArchiveChatForm as ArchiveChatFormModel,
  archiveChatForm,
  archiveChatInput,
} from "./archive-chat-form";
import type { ChatSheetParams } from "./chat-sheet-params";
import { ChatSheetStateScreen } from "./chat-sheet-states";
import { useChatRecord } from "./use-chat-record";
import { runAfterSheetClose } from "@/navigation/after-transition";
import { closeScreen } from "@/navigation/close-screen";

/** What happens to the worktree, under the worktree switch. The branch name is code. */
function WorktreeNotice({
  notice,
  checking,
}: {
  notice: ArchiveChatFormModel["notice"];
  checking: boolean;
}): ReactElement {
  const theme = useAppTheme();
  return (
    <View style={styles.footer}>
      {checking ? (
        <View style={styles.checking} accessibilityRole="progressbar">
          <LoaderSpinner size={14} color={theme.desktop.mutedForeground} />
          <Text variant="footnote" style={styles.checkingText}>
            {ARCHIVE_CHAT_TEXT.checkingWorktree}
          </Text>
        </View>
      ) : null}
      {notice.kind === "delete_branch" ? (
        <Text variant="footnote" tone="secondary">
          {"Branch "}
          <Text variant="monoSmall" tone="secondary">
            {notice.branchName ?? "…"}
          </Text>{" "}
          {notice.consequence}
        </Text>
      ) : (
        <Text variant="footnote" tone="secondary">
          {notice.text}
        </Text>
      )}
    </View>
  );
}

type ArchiveTarget = { workspace: WorkspaceRecord; record: WorkspaceSession };

/** The chat that the sheet archives: its runtime, title, and working directory. */
function ArchivedChatCard({ record }: { record: WorkspaceSession }): ReactElement {
  return (
    <View style={styles.chatCard}>
      <View style={styles.runtimeTile}>
        <RuntimeIcon runtimeKind={record.runtimeKind} size={16} />
      </View>
      <View style={styles.chatText}>
        <Text style={styles.chatTitle}>{workspaceSessionTitle(record)}</Text>
        <Text variant="monoSmall" selectable style={styles.chatPath}>
          {record.executionTarget.workingDirectory}
        </Text>
      </View>
    </View>
  );
}

/** The worktree switch and what happens to the worktree, or the note of a repository chat. */
function WorktreeChoice({
  form,
  checking,
  disabled,
  onChange,
}: {
  form: ArchiveChatFormModel;
  checking: boolean;
  disabled: boolean;
  onChange: (removeWorktree: boolean) => void;
}): ReactElement | null {
  const { notice } = form;
  if (!form.offersWorktreeRemoval) {
    if (notice.kind === "delete_branch") return null;
    return (
      <Text variant="footnote" style={styles.muted}>
        {notice.text}
      </Text>
    );
  }
  return (
    <View style={styles.worktree}>
      <SwitchCard
        label={ARCHIVE_CHAT_TEXT.removeWorktree}
        value={form.removeWorktree}
        onValueChange={onChange}
        disabled={disabled || form.sharedNotice !== null || form.taskNotice !== null}
      />
      {form.sharedNotice ? (
        <Text variant="footnote" style={styles.muted}>
          {form.sharedNotice}
        </Text>
      ) : null}
      {form.taskNotice ? (
        <Text variant="footnote" style={styles.muted}>
          {form.taskNotice}
        </Text>
      ) : null}
      <WorktreeNotice notice={notice} checking={checking} />
    </View>
  );
}

/** What happens to the files of a No project session. */
function SessionFolderNotices({ plan }: { plan: SessionFolderArchivePlan }): ReactElement {
  return (
    <View style={styles.footer}>
      <Text variant="footnote" tone="secondary">
        {plan.notice}
      </Text>
      {plan.archivedNotice && !plan.deletes ? (
        <Text variant="footnote" tone="secondary">
          {plan.archivedNotice}
        </Text>
      ) : null}
      {plan.archivedNotice && plan.deletes ? (
        <ArchiveWarning text={plan.archivedNotice} marked />
      ) : null}
    </View>
  );
}

/** The folder switch of a No project session. */
function SessionFolderChoice({
  plan,
  deletion,
  disabled,
  onChange,
}: {
  plan: SessionFolderArchivePlan;
  /** The plan with the switch on. Its text keeps its place, so the switch does not move the sheet. */
  deletion: SessionFolderArchivePlan | null;
  disabled: boolean;
  onChange: (deletesFolder: boolean) => void;
}): ReactElement {
  return (
    <View style={styles.worktree}>
      <SwitchCard
        label={ARCHIVE_CHAT_TEXT.deleteSessionFolder}
        value={plan.deletes}
        onValueChange={onChange}
        disabled={disabled || !plan.canDelete}
      />
      {plan.canDelete && !plan.deletes && deletion ? (
        <View>
          <View
            style={styles.reserved}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <SessionFolderNotices plan={deletion} />
          </View>
          <View style={styles.overReserved}>
            <SessionFolderNotices plan={plan} />
          </View>
        </View>
      ) : (
        <SessionFolderNotices plan={plan} />
      )}
    </View>
  );
}

/** One warning about data that the archive deletes. */
function ArchiveWarning({ text, marked }: { text: string; marked: boolean }): ReactElement {
  const theme = useAppTheme();
  return (
    <View style={styles.warning} accessible accessibilityRole="alert">
      {marked ? (
        <Icon name="triangle-alert" size={16} colorValue={theme.desktop.destructiveMuted} />
      ) : null}
      <Text variant="footnote" style={styles.warningText}>
        {text}
      </Text>
    </View>
  );
}

/** Failures of the worktree or folder check, and the worktree warnings. */
function ArchiveProblems({
  title,
  checkError,
  onCheckAgain,
  warnings,
}: {
  title: string;
  checkError: unknown;
  onCheckAgain: () => void;
  warnings: ArchiveChatFormModel["warnings"];
}): ReactElement {
  return (
    <>
      {checkError ? (
        <Callout
          tone="destructive"
          title={title}
          message={errorMessage(checkError)}
          action={
            <Button
              icon="refresh"
              label="Check again"
              size="sm"
              variant="outline"
              onPress={onCheckAgain}
            />
          }
        />
      ) : null}
      {/* As on desktop, only the local changes warning has the alert mark. */}
      {warnings.map((warning) => (
        <ArchiveWarning
          key={warning.kind}
          text={warning.text}
          marked={warning.kind === "local_changes"}
        />
      ))}
    </>
  );
}

function ArchiveChatForm({
  target,
  archive,
  onConfirm,
}: {
  target: ArchiveTarget;
  archive: ReturnType<typeof useArchiveWorkspaceSession>;
  onConfirm: (input: ArchiveWorkspaceSessionInput) => void;
}): ReactElement {
  const { workspace, record } = target;
  const sideChats = useHostCapability(REMOTE_SIDE_CHATS_CAPABILITY);
  const navigation = useNavigation();
  const fontScale = useFontScale();
  const enlarged = fontScale > 1.3;
  // As on desktop, worktree removal starts turned on. The files of a session folder have no other
  // copy, so their deletion starts turned off.
  const [wantsRemoval, setWantsRemoval] = useState(() => !isSessionFolderChat(record));
  const needsPreview = needsArchivePreview(record);
  const preview = useQuery({
    ...workspaceSessionArchivePreviewQueryOptions(workspace.workspaceId, record.id),
    enabled: needsPreview,
  });
  const form = archiveChatForm({
    record,
    wantsRemoval,
    preview,
    isArchiving: archive.isPending,
  });
  const { sessionFolder } = form;
  const confirm = () => {
    if (form.canArchive) onConfirm(archiveChatInput({ workspace, record, wantsRemoval, preview }));
  };
  return (
    <SheetFrame
      title={ARCHIVE_CHAT_TEXT.title}
      subtitle={ARCHIVE_CHAT_TEXT.description}
      closable={!archive.isPending}
      loading={
        needsPreview && preview.data === undefined && preview.isFetching && !archive.isPending
      }
    >
      <View style={styles.body}>
        <ArchivedChatCard record={record} />
        <Text variant="footnote" style={styles.muted}>
          {sideChats ? ARCHIVE_CHAT_TEXT.stopsWorkAndSideChats : ARCHIVE_CHAT_TEXT.stopsWork}
        </Text>
        {sessionFolder ? (
          <SessionFolderChoice
            plan={sessionFolder}
            deletion={sessionFolderArchivePlan(record, true, preview)}
            disabled={archive.isPending}
            onChange={setWantsRemoval}
          />
        ) : (
          <WorktreeChoice
            form={form}
            checking={preview.isFetching}
            disabled={archive.isPending}
            onChange={setWantsRemoval}
          />
        )}
        <ArchiveProblems
          title={sessionFolder ? "Folder check failed" : "Worktree check failed"}
          // An archive that keeps the worktree does not need the check. A folder cannot be deleted
          // without it, so its failure always shows.
          checkError={sessionFolder || form.removeWorktree ? preview.error : null}
          onCheckAgain={() => {
            void preview.refetch();
          }}
          warnings={form.warnings}
        />
        <View style={[styles.actions, enlarged && styles.stackedActions]}>
          <Button
            label="Cancel"
            variant="outline"
            size="lg"
            fill
            style={[styles.action, enlarged && styles.stackedAction]}
            disabled={archive.isPending}
            onPress={() => closeScreen(navigation)}
          />
          <Button
            label={archive.isPending ? ARCHIVE_CHAT_TEXT.confirming : ARCHIVE_CHAT_TEXT.confirm}
            variant={form.destructive ? "destructive" : "filled"}
            size="lg"
            icon="archive"
            fill
            style={[styles.action, enlarged && styles.stackedAction]}
            command
            loading={archive.isPending}
            disabled={!form.canArchive}
            onPress={confirm}
          />
        </View>
      </View>
    </SheetFrame>
  );
}

function ArchiveChatRead({ params }: { params: ChatSheetParams }): ReactElement {
  const navigation = useNavigation();
  const reducedMotion = useReducedMotion();
  const read = useChatRecord(params.workspaceId, params.sessionId);
  const archive = useArchiveWorkspaceSession(params.workspaceId, params.sessionId);
  if (read.status !== "ready")
    return <ChatSheetStateScreen title={ARCHIVE_CHAT_TEXT.title} read={read} />;
  return (
    <ArchiveChatForm
      target={read}
      archive={archive}
      onConfirm={(input) => {
        closeScreen(navigation);
        // The archive takes the row out of the Sessions list at once.
        runAfterSheetClose(reducedMotion, () => {
          void archive.submit(input, {
            workspaceLabel: read.workspace.workspaceName,
            targetLabel: workspaceSessionTitle(read.record),
          });
        });
      }}
    />
  );
}

/**
 * Archives a chat with the desktop rules: it stops the chat's work and can remove its worktree or
 * its session folder.
 * Null params show a bad link.
 */
export function ArchiveChatSheet({ params }: { params: ChatSheetParams | null }): ReactElement {
  if (!params)
    return <ChatSheetStateScreen title={ARCHIVE_CHAT_TEXT.title} read={{ status: "invalid" }} />;
  return <ArchiveChatRead params={params} />;
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.lg },
  chatCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.space.md,
    padding: theme.space.md,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.colors.panelFill,
  },
  runtimeTile: {
    width: 32,
    height: 32,
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.desktop.background,
  },
  chatText: { flex: 1, minWidth: 0, gap: 4 },
  chatTitle: {
    ...theme.type.body,
    fontFamily: theme.fonts.sans.medium,
    fontWeight: "500",
    color: theme.desktop.foreground,
  },
  chatPath: { color: theme.desktop.mutedForeground },
  muted: { color: theme.desktop.mutedForeground },
  worktree: { gap: theme.space.sm },
  footer: { gap: theme.space.sm },
  reserved: { opacity: 0 },
  overReserved: { position: "absolute", top: 0, left: 0, right: 0 },
  checking: { flexDirection: "row", alignItems: "center", gap: theme.space.sm },
  checkingText: { color: theme.desktop.mutedForeground },
  warning: { flexDirection: "row", gap: theme.space.sm, alignItems: "flex-start" },
  warningText: { flex: 1, color: theme.desktop.destructiveMuted },
  actions: { flexDirection: "row", gap: theme.space.md },
  stackedActions: { flexDirection: "column" },
  // Each button starts from the width of its label, so the longer label stays on one line.
  action: { flexGrow: 1, flexShrink: 1, flexBasis: "auto", minWidth: 0 },
  stackedAction: { flexGrow: 0, flexShrink: 0 },
}));
