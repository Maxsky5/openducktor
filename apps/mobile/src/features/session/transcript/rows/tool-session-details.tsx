import { readToolDetailsError } from "@openducktor/frontend-core/sessions/messages/agent-chat-tool-presentation";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  SESSION_REPLY_CUT_NOTE,
  type SessionToolLine,
} from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import { plural } from "@openducktor/frontend-core/lib/plural";
import {
  readSessionReadPage,
  SESSION_READ_CUT_NOTE,
  type SessionReadSender,
} from "@openducktor/frontend-core/sessions/messages/session-read-page";
import type { ReactElement, ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { MarkdownView } from "@/rich-content/markdown/markdown-view";
import { useAppTheme } from "@/theme/app-theme-context";
import { sansWeight } from "@/theme/tokens";
import { Icon, type IconName } from "@/ui/icon";
import { Text } from "@/ui/text";
import { CopyControl } from "./row-parts";
import { useTranscriptRows } from "../transcript-rows-context";
import { SessionToolStatusIcon, SessionToolTargetChip } from "./session-tool-target";
import { DetailsError, type DetailsTiming, RawCallData, StatusLine } from "./tool-details-parts";

/** A labeled part of the details, such as the session or the message. */
function DetailsSection({
  label,
  action,
  children,
}: {
  label: string;
  action?: ReactNode;
  children: ReactNode;
}): ReactElement {
  const { desktop } = useAppTheme();
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={[styles.sectionTitle, { color: desktop.foreground }]}>{label}</Text>
        {action}
      </View>
      {children}
    </View>
  );
}

/** A message between agents as Markdown, in a frame that the reader can copy. */
function MessageSection({
  label,
  text,
  notes = [],
}: {
  label: string;
  text: string;
  notes?: readonly string[];
}): ReactElement {
  const { desktop } = useAppTheme();
  const { sessionRef } = useTranscriptRows();
  return (
    <DetailsSection
      label={label}
      action={
        <CopyControl
          text={text}
          what={label}
          accessibilityLabel={`Copy ${label.toLowerCase()}`}
          color={desktop.mutedForeground}
        />
      }
    >
      <View style={[styles.frame, { borderColor: desktop.border }]}>
        <MarkdownView markdown={text} runnerId={sessionRef.runnerId} selectable />
      </View>
      {notes.map((note) => (
        <Text key={note} style={[styles.note, { color: desktop.mutedForeground }]}>
          {note}
        </Text>
      ))}
    </DetailsSection>
  );
}

const SENDER_ICONS = {
  user: "user",
  agent: "bot",
  automation: "zap",
  tools: "plug",
} as const satisfies Record<Exclude<SessionReadSender["kind"], "session">, IconName>;

/** Who wrote a message of a read session: a chip for another agent, else an icon and a name. */
function ReadSender({ sender }: { sender: SessionReadSender }): ReactElement {
  const { desktop } = useAppTheme();
  if (sender.kind === "session") return <SessionToolTargetChip target={sender.target} />;
  return (
    <View style={styles.sender}>
      <Icon name={SENDER_ICONS[sender.kind]} size={14} colorValue={desktop.mutedForeground} />
      <Text numberOfLines={1} style={[styles.senderLabel, { color: desktop.foreground }]}>
        {sender.label}
      </Text>
    </View>
  );
}

function PageEdge({ text }: { text: string }): ReactElement {
  const { desktop } = useAppTheme();
  return (
    <Text style={[styles.note, styles.pageEdge, { color: desktop.mutedForeground }]}>{text}</Text>
  );
}

/**
 * The desktop `ReadMessages`: the messages that a read of a session got, oldest first, as a short
 * transcript. The list says when the session has messages before or after them.
 */
function ReadMessages({ meta }: { meta: ToolMeta }): ReactElement | null {
  const { desktop } = useAppTheme();
  const { sessionRef } = useTranscriptRows();
  const page = readSessionReadPage(meta);
  if (!page) return null;
  const divider = { borderTopWidth: StyleSheet.hairlineWidth, borderColor: desktop.border };
  return (
    <DetailsSection
      label="Messages"
      action={
        <Text style={[styles.note, { color: desktop.mutedForeground }]}>
          {plural(page.messages.length, "message")}
        </Text>
      }
    >
      <View style={[styles.list, { borderColor: desktop.border }]}>
        {page.hasEarlier ? <PageEdge text="Earlier messages are not in this read." /> : null}
        {/* A read gets a page of at most a few dozen messages, so they render in the details. */}
        {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list */}
        {page.messages.map((message, index) => (
          <View
            key={message.key}
            style={[styles.readMessage, (index > 0 || page.hasEarlier) && divider]}
          >
            <View style={styles.readHeader}>
              <ReadSender sender={message.sender} />
              <Text style={[styles.time, { color: desktop.mutedForeground }]}>{message.time}</Text>
            </View>
            <MarkdownView markdown={message.text} runnerId={sessionRef.runnerId} selectable />
            {message.isCut ? (
              <Text style={[styles.note, { color: desktop.mutedForeground }]}>
                {SESSION_READ_CUT_NOTE}
              </Text>
            ) : null}
          </View>
        ))}
        {page.messages.length === 0 ? <PageEdge text="The read got no messages." /> : null}
        {page.hasLater ? (
          <View style={page.messages.length > 0 ? divider : null}>
            <PageEdge text="Later messages are not in this read." />
          </View>
        ) : null}
      </View>
    </DetailsSection>
  );
}

/**
 * The desktop `SessionToolDetails`: the details of a session tool call that reads or messages
 * another session. They show the session, what happened to a sent message, the message and the
 * reply as Markdown, the messages that a read got, and the raw input and output, closed at first.
 */
export function SessionToolDetails({
  meta,
  line,
  messageTimestamp,
  timeLabel,
}: { meta: ToolMeta; line: SessionToolLine } & DetailsTiming): ReactElement {
  const { desktop } = useAppTheme();
  const error = readToolDetailsError(meta);
  const { message, status, detail } = line;
  const isSend = line.kind === "send";
  return (
    <ScrollView style={styles.fillHeight} contentContainerStyle={styles.padded}>
      <StatusLine
        meta={meta}
        messageTimestamp={messageTimestamp}
        timeLabel={timeLabel}
        exitCode={null}
        timeoutMs={null}
      />
      {error ? <DetailsError error={error} /> : null}
      {line.target ? (
        <DetailsSection label="Session">
          <View style={styles.chipRow}>
            <SessionToolTargetChip target={line.target} />
          </View>
        </DetailsSection>
      ) : null}
      {status ? (
        <DetailsSection label={isSend ? "Delivery" : "Result"}>
          <View style={styles.statusRow}>
            <View style={styles.statusIcon}>
              <SessionToolStatusIcon status={status} />
            </View>
            <Text style={[styles.statusText, { color: desktop.mutedForeground }]}>
              <Text style={[styles.statusLabel, { color: desktop.foreground }]}>
                {status.label}.
              </Text>{" "}
              {status.description}
            </Text>
          </View>
        </DetailsSection>
      ) : null}
      {isSend && message ? <MessageSection label="Message" text={message.text} /> : null}
      {!isSend && message ? (
        <MessageSection
          label="Reply"
          text={message.text}
          notes={message.isCut ? [SESSION_REPLY_CUT_NOTE] : []}
        />
      ) : null}
      {line.kind === "read" ? <ReadMessages meta={meta} /> : null}
      {detail ? (
        <Text style={[styles.statusText, { color: desktop.mutedForeground }]}>{detail}</Text>
      ) : null}
      <RawCallData meta={meta} />
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  fillHeight: { flex: 1 },
  padded: {
    gap: theme.space.md,
    paddingHorizontal: theme.layout.screenPadding,
    paddingTop: theme.space.sm,
    paddingBottom: theme.space.lg,
  },
  section: { gap: 6 },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
    minHeight: 28,
  },
  sectionTitle: { ...sansWeight("medium"), fontSize: 13, lineHeight: 18 },
  chipRow: { flexDirection: "row", minWidth: 0 },
  statusRow: { flexDirection: "row", alignItems: "flex-start", gap: theme.space.sm },
  statusIcon: { height: 18, justifyContent: "center" },
  statusText: { ...sansWeight("regular"), flex: 1, fontSize: 12.5, lineHeight: 18 },
  statusLabel: { ...sansWeight("medium") },
  // The desktop `rounded-lg border px-3 py-2.5`.
  frame: {
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
  },
  note: { ...sansWeight("regular"), fontSize: 11.5, lineHeight: 16 },
  // The desktop `divide-y rounded-lg border`.
  list: { borderWidth: 1, borderRadius: theme.radius.sm, overflow: "hidden" },
  // The desktop `space-y-1 px-3 py-2.5`.
  readMessage: { gap: theme.space.xs, paddingHorizontal: theme.space.md, paddingVertical: 10 },
  readHeader: { flexDirection: "row", alignItems: "center", gap: theme.space.sm },
  sender: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 },
  senderLabel: { ...sansWeight("medium"), fontSize: 12.5, lineHeight: 18, flexShrink: 1 },
  time: {
    ...sansWeight("regular"),
    marginLeft: "auto",
    fontSize: 11.5,
    lineHeight: 16,
    fontVariant: ["tabular-nums"],
  },
  pageEdge: { paddingHorizontal: theme.space.md, paddingVertical: theme.space.sm },
}));
