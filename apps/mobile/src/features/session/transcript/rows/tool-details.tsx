import { useRecyclingState } from "@shopify/flash-list";
import type { AgentNativeFileReference, AgentToolResultContent } from "@openducktor/contracts";
import {
  FILE_DIFF_UNAVAILABLE_MESSAGE,
  hasDeferredFileEditDetails,
  isDeferredFileEditEntry,
  NO_ANSWER_YET_LABEL,
  readQuestionAnswerEntries,
  readQuestionAnswerText,
  readToolFileEdits,
  toolResultContentEntries,
} from "@openducktor/frontend-core/sessions/messages/agent-chat-tool-presentation";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  ToolPartSessionContext,
  useToolPartDetails,
} from "@openducktor/frontend-core/sessions/messages/use-tool-part-details";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { memo, type ReactElement, type ReactNode, useLayoutEffect, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useFeedbackStore } from "@/app-shell/app-services";
import { writeDataUri } from "@/platform/resource-files";
import { useResourceFiles } from "@/platform/resource-files-context";
import { shareDeviceFile } from "@/rich-content/images/use-image-actions";
import { useAppTheme } from "@/theme/app-theme-context";
import { monoWeight, sansWeight } from "@/theme/tokens";
import { Icon } from "@/ui/icon";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useToolPartSession, useTranscriptRows } from "../transcript-rows-context";
import { FileEditView } from "./file-edit-view";
import { PreText } from "./row-parts";

/**
 * Renders `children` with the call. When compact history cut the call, it renders the cut call
 * until a box of the call reads the full call, and then the full call.
 */
export function WithFullToolPart({
  meta,
  children,
}: {
  meta: ToolMeta;
  children: (shown: ToolMeta) => ReactElement;
}): ReactElement {
  if (!meta.detailsOmitted) return children(meta);
  return (
    <ToolPartSessionProvider>
      <FullToolPart meta={meta}>{children}</FullToolPart>
    </ToolPartSessionProvider>
  );
}

/** Gives the calls under it the session that reads their full details. */
export function ToolPartSessionProvider({ children }: { children: ReactNode }): ReactElement {
  const session = useToolPartSession();
  return <ToolPartSessionContext value={session}>{children}</ToolPartSessionContext>;
}

function FullToolPart({
  meta,
  children,
}: {
  meta: ToolMeta;
  children: (shown: ToolMeta) => ReactElement;
}): ReactElement {
  const { meta: full } = useToolPartDetails(meta, false);
  const read = !full.detailsOmitted;
  // The full text is taller than the loader. A FlashList recycling state change measures the row
  // again in the same frame, and resets when the list reuses the view for another call.
  const [shown, setShown] = useRecyclingState(read, [meta.partId, meta.callId]);
  useLayoutEffect(() => {
    if (read && !shown) setShown(true);
  }, [read, setShown, shown]);
  return children(shown ? full : meta);
}

/** The body of an open box whose text compact history cut: it reads the full call. */
export function ToolPartLoader({
  meta,
  what,
  color,
}: {
  meta: ToolMeta;
  what: "input" | "output";
  color: string;
}): ReactElement {
  const { error, retry } = useToolPartDetails(meta, true);
  if (error !== null)
    return (
      <View style={styles.file}>
        <Text selectable style={[styles.fileText, { color }]}>
          {error}
        </Text>
        <Touchable
          feedback="opacity"
          onPress={retry}
          accessibilityRole="button"
          accessibilityLabel={`Retry loading the full ${what}`}
          style={styles.download}
        >
          <Text style={[styles.fileText, styles.downloadText, { color }]}>Retry</Text>
        </Touchable>
      </View>
    );
  return (
    <View style={styles.loading} accessible accessibilityLabel={`Loading the full ${what}`}>
      <LoaderSpinner size={12} color={color} />
      <Text style={[styles.fileText, { color }]}>{`Loading the full ${what}…`}</Text>
    </View>
  );
}

/**
 * The desktop `AgentToolResultContentView`: text as pre text, files as native file lines.
 * Falls back to `output` when `content` is absent or empty.
 */
export function ToolOutput({
  content,
  output,
  color,
}: {
  content: AgentToolResultContent[] | undefined;
  output: string | undefined;
  color: string;
}): ReactElement {
  const entries = useMemo(() => toolResultContentEntries(content, output), [content, output]);
  return (
    <>
      {entries.map(({ value, key }) =>
        value.kind === "text" ? (
          <PreText key={key} text={value.text} color={color} />
        ) : (
          <NativeFileReference key={key} file={value.file} color={color} />
        ),
      )}
    </>
  );
}

/** The desktop `AgentNativeFileReferenceView`: file name, type, non-data URI, download, and reason. */
function NativeFileReference({
  file,
  color,
}: {
  file: AgentNativeFileReference;
  color: string;
}): ReactElement {
  const theme = useAppTheme();
  const displayName = file.name ?? "Native file";
  const showRawUri = Boolean(file.uri && !file.uri.startsWith("data:"));
  return (
    <View style={styles.file}>
      <Text selectable style={[styles.fileText, { color }]}>
        {`${displayName}${file.mime ? ` (${file.mime})` : ""}`}
      </Text>
      {showRawUri ? (
        <Text selectable style={[styles.fileUri, { color: theme.desktop.mutedForeground }]}>
          {file.uri}
        </Text>
      ) : null}
      {file.downloadUri ? (
        <DownloadAttachment
          downloadUri={file.downloadUri}
          name={file.name ?? "attachment"}
          color={color}
        />
      ) : null}
      {file.unavailableReason ? (
        <Text style={[styles.fileText, { color: theme.desktop.mutedForeground }]}>
          {file.unavailableReason}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * The desktop "Download attachment" link of a native file. The phone writes the file to the
 * device cache and opens the share sheet, which saves or sends it.
 */
function DownloadAttachment({
  downloadUri,
  name,
  color,
}: {
  downloadUri: string;
  name: string;
  color: string;
}): ReactElement {
  const files = useResourceFiles();
  const { feedback } = useFeedbackStore();
  // The list reuses the view of a row for other rows, so the flag resets for another file.
  const [busy, setBusy] = useRecyclingState(false, [downloadUri]);
  const download = async (): Promise<void> => {
    setBusy(true);
    try {
      const saved = await writeDataUri(files, downloadUri);
      if (!saved) {
        feedback.show("error", "Could not read attachment", {
          description: "The attachment data is not valid.",
        });
        setBusy(false);
        return;
      }
      if (!(await shareDeviceFile(saved.uri, name, saved.mediaType))) {
        feedback.show("warning", "Sharing is not available");
      }
    } catch (cause) {
      feedback.show("error", "Could not save attachment", {
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };
  return (
    <Touchable
      feedback="opacity"
      disabled={busy}
      onPress={() => void download()}
      accessibilityRole="button"
      accessibilityLabel={`Download attachment ${name}`}
      accessibilityHint="Opens the share sheet to save the file."
      accessibilityState={{ busy }}
      style={styles.download}
    >
      <Text style={[styles.fileText, styles.downloadText, { color }]}>Download attachment</Text>
      {busy ? <LoaderSpinner size={12} color={color} /> : null}
    </Touchable>
  );
}

/**
 * The desktop `QuestionToolAnswers`: one line for each question under the tool line, with the
 * answer of one question alone, or the label or prompt of each of several questions before its
 * answer. The tool details show the options and the full text.
 */
export const QuestionAnswers = memo(function QuestionAnswers({
  meta,
}: {
  meta: ToolMeta;
}): ReactElement | null {
  const theme = useAppTheme();
  const entries = useMemo(() => readQuestionAnswerEntries(meta), [meta]);
  if (entries.length === 0) return null;
  const showsLabels = entries.length > 1;
  return (
    <View style={styles.answers}>
      {entries.map(({ key, detail }) => {
        const answer = readQuestionAnswerText(detail);
        return (
          <View key={key} style={styles.answerLine}>
            <Icon name="corner-down-right" size={12} colorValue={theme.desktop.mutedForeground} />
            {showsLabels ? (
              <Text selectable numberOfLines={1} style={styles.answerLabel}>
                {detail.header ?? detail.prompt}
              </Text>
            ) : null}
            <Text selectable numberOfLines={1} style={answer ? styles.answer : styles.noAnswer}>
              {answer || NO_ANSWER_YET_LABEL}
            </Text>
          </View>
        );
      })}
    </View>
  );
});

/** The files that a file edit call changed, each as a desktop file edit card. */
export const ToolFileEdits = memo(function ToolFileEdits({
  meta,
  resetKey,
  open,
}: {
  meta: ToolMeta;
  resetKey: string;
  /** Opens the changes at first. The `expandFileDiffsByDefault` setting decides otherwise. */
  open?: boolean;
}): ReactElement | null {
  const { workingDirectory, expandFileDiffsByDefault } = useTranscriptRows();
  const { edits, diffUnavailable } = useMemo(
    () => readToolFileEdits(meta, workingDirectory),
    [meta, workingDirectory],
  );
  if (edits.length === 0 && !diffUnavailable) return null;
  const deferred = hasDeferredFileEditDetails(meta);
  const defaultOpen = open ?? expandFileDiffsByDefault;
  const content = (
    <>
      {edits.map((data) => (
        <FileEditView
          key={data.filePath}
          data={data}
          deferredMeta={isDeferredFileEditEntry(data, meta) ? meta : null}
          resetKey={`${resetKey}:file:${data.filePath}`}
          defaultOpen={defaultOpen}
        />
      ))}
      {diffUnavailable ? (
        <Text style={styles.unavailable}>{FILE_DIFF_UNAVAILABLE_MESSAGE}</Text>
      ) : null}
    </>
  );
  return deferred ? <ToolPartSessionProvider>{content}</ToolPartSessionProvider> : content;
});

const styles = StyleSheet.create((theme) => ({
  file: { gap: theme.space.xs },
  fileText: { ...sansWeight("regular"), fontSize: 13, lineHeight: 18 },
  fileUri: { ...monoWeight("regular"), fontSize: 12, lineHeight: 17 },
  download: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start" },
  downloadText: { textDecorationLine: "underline" },
  loading: { flexDirection: "row", alignItems: "center", gap: 6 },
  // Under the tool name: the line padding, the 14-point icon, and the 8-point gap.
  answers: { gap: 2, paddingLeft: theme.space.xs + 14 + 8, paddingRight: theme.space.xs },
  answerLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  answerLabel: {
    ...sansWeight("regular"),
    fontSize: 12.5,
    lineHeight: 18,
    flexShrink: 0,
    maxWidth: "40%",
    color: theme.desktop.mutedForeground,
  },
  answer: {
    ...sansWeight("regular"),
    fontSize: 12.5,
    lineHeight: 18,
    flexShrink: 1,
    color: theme.desktop.foreground,
  },
  noAnswer: {
    ...sansWeight("regular"),
    fontSize: 12.5,
    lineHeight: 18,
    flexShrink: 1,
    fontStyle: "italic",
    color: theme.desktop.mutedForeground,
  },
  unavailable: {
    marginHorizontal: theme.space.xs,
    ...sansWeight("regular"),
    fontSize: 12,
    lineHeight: 16,
    color: theme.desktop.mutedForeground,
  },
}));
