import type { ChatFileScope } from "@openducktor/contracts";
import type { ChatCitationSelector } from "@openducktor/frontend-core/citations/chat-citations";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { isMarkdownFile } from "@openducktor/frontend-core/lib/markdown-file";
import { workspaceFilePreviewQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import type { FlashListRef, ListRenderItem } from "@shopify/flash-list";
import { FlashList } from "@/ui/flash-list";
import { useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { type ReactElement, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  useDocumentPassageMarks,
  useMissingPassageNotice,
} from "@/features/session/citations/use-passage-marks";
import { useListMarkReveal } from "@/features/session/citations/use-list-mark-reveal";
import { useCommandGate } from "@/host-session/active-session-context";
import { highlightLines, languageForFilePath } from "@/rich-content/code/highlight";
import { type BlockCitationMarks, blockCitationMarks } from "@/rich-content/markdown/citation-text";
import { MarkdownMarkRevealContext } from "@/rich-content/markdown/markdown-context";
import { MarkdownChunkView } from "@/rich-content/markdown/markdown-chunk-view";
import { type MarkdownChunkRow, markdownChunkRows } from "@/rich-content/markdown/markdown-chunks";
import {
  readMarkdownDocument,
  splitCompleteMarkdown,
} from "@/rich-content/markdown/markdown-document";
import { markdownBlockGap } from "@/rich-content/markdown/markdown-spacing";
import type { PassageDocument } from "@/rich-content/markdown/passage-marks";
import {
  type MarkdownBlock,
  type MarkdownDefinitions,
  MarkdownBlockView,
  useBlockMarkReveal,
} from "@/rich-content/markdown/markdown-view";
import { useListViewport, ViewportProvider } from "@/rich-content/viewport/use-in-viewport";
import { PIERRE_COLORS } from "@/rich-content/diff/pierre-colors";
import { useAppTheme } from "@/theme/app-theme-context";
import { SegmentedControl } from "@/ui/fields";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { useScreenEndSpace } from "@/ui/screen";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";
import { Callout } from "@/ui/callout";
import { Text } from "@/ui/text";
import { CodeLineRow } from "./code-line-row";
import {
  fileContentView,
  HIGHLIGHT_LINE_LIMIT,
  lineNumberColumnChars,
  markedLines,
  textLineCount,
} from "./file-content-model";
import { useScreenInView } from "@/navigation/use-screen-in-view";

/**
 * A read-only view of one file, as the desktop file preview: the code view with line numbers and
 * the desktop syntax colors, a formatted Markdown document, or the image on a muted page.
 */
export function FileViewer({
  rootPath,
  relativePath,
  scope,
  showsPath = false,
  onClose,
}: {
  rootPath: string;
  relativePath: string;
  /** The chat that owns the file, so the host checks that the file is in its directory. */
  scope: ChatFileScope | undefined;
  /** True when no navigation bar names the file, such as the detail pane of a wide screen. */
  showsPath?: boolean | undefined;
  /** Closes the preview, such as in the detail pane of a wide screen. */
  onClose?: (() => void) | undefined;
}): ReactElement {
  const inView = useScreenInView();
  const gate = useCommandGate();
  const query = useQuery({
    ...workspaceFilePreviewQueryOptions(rootPath, relativePath, scope),
    enabled: inView,
  });
  const content = useMemo(() => (query.data ? fileContentView(query.data) : null), [query.data]);
  const { refetch } = query;
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);

  let body: ReactElement;
  if (!content) {
    body = query.error ? (
      <ErrorState
        title="Could Not Read the File"
        message={errorMessage(query.error)}
        onRetry={gate.open ? retry : undefined}
      />
    ) : (
      <LoadingState label="Loading file" />
    );
  } else if (content.kind === "message") {
    body = <EmptyState icon="file-warning" title={content.title} message={content.message} />;
  } else if (content.kind === "image") {
    body = <ImagePreview uri={content.uri} path={relativePath} />;
  } else if (isMarkdownFile(relativePath)) {
    body = <MarkdownFile path={relativePath} contents={content.contents} />;
  } else {
    body = <CodeLines path={relativePath} contents={content.contents} />;
  }
  return (
    <View style={styles.fill}>
      {showsPath ? <PreviewHeader path={relativePath} onClose={onClose} /> : null}
      {content && query.error ? (
        // A failed read keeps the last content, so the view tells that it can be out of date.
        <View style={styles.notice}>
          <Callout
            tone="destructive"
            title="Refresh failed"
            message={`${errorMessage(query.error)} The view shows the last loaded content.`}
          />
        </View>
      ) : null}
      {body}
    </View>
  );
}

/** The desktop preview header: a code file icon and the path, with a close control. */
function PreviewHeader({
  path,
  onClose,
}: {
  path: string;
  onClose: (() => void) | undefined;
}): ReactElement {
  const theme = useAppTheme();
  return (
    <View style={styles.header}>
      <Icon name="file-code-2" size={16} colorValue={theme.desktop.mutedForeground} />
      <Text
        variant="callout"
        weight="medium"
        numberOfLines={1}
        ellipsizeMode="middle"
        selectable
        accessibilityRole="header"
        style={styles.fill}
      >
        {path}
      </Text>
      {onClose ? (
        <IconButton
          icon="x"
          size={16}
          color="secondaryLabel"
          accessibilityLabel="Close file preview"
          onPress={onClose}
        />
      ) : null}
    </View>
  );
}

export function ImagePreview({ uri, path }: { uri: string; path: string }): ReactElement {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <EmptyState
        icon="file-warning"
        title="Image Unavailable"
        message="The image could not be displayed. Check that the file is a supported image."
      />
    );
  }
  return (
    <View style={styles.image}>
      <Image
        source={{ uri }}
        contentFit="contain"
        style={styles.fill}
        accessibilityLabel={`Image ${path}`}
        onError={() => setFailed(true)}
      />
    </View>
  );
}

const MARKDOWN_MODES = [
  { value: "preview", label: "Preview" },
  { value: "source", label: "Source" },
] as const;

/**
 * A Markdown file as the desktop shows it: a formatted document. Source shows the raw text with
 * line numbers, since the phone has no editor.
 */
export function MarkdownFile({
  path,
  contents,
  mark = null,
}: {
  path: string;
  contents: string;
  /** A cited passage that the preview marks and scrolls to, or null. */
  mark?: ChatCitationSelector | null;
}): ReactElement {
  const [mode, setMode] = useState<(typeof MARKDOWN_MODES)[number]["value"]>("preview");
  return (
    <View style={styles.fill}>
      <View style={styles.modes}>
        <SegmentedControl
          label="Markdown view"
          options={MARKDOWN_MODES}
          value={mode}
          onChange={setMode}
        />
      </View>
      {mode === "preview" ? (
        <MarkdownPreview path={path} contents={contents} mark={mark} />
      ) : (
        <CodeLines path={path} contents={contents} />
      )}
    </View>
  );
}

type MarkdownRow =
  | { kind: "block"; block: MarkdownBlock; gap: number; definitions: MarkdownDefinitions }
  | ({ kind: "chunk" } & MarkdownChunkRow);

const markdownRowKey = (row: MarkdownRow): string =>
  row.kind === "block" ? row.block.key : `chunk:${row.chunk.start}`;
const markdownRowType = (row: MarkdownRow): string =>
  row.kind === "block" ? row.block.route : row.kind;

function markdownRows(contents: string, path: string): MarkdownRow[] {
  const chunks = splitCompleteMarkdown(contents, `file:${path}`);
  if (chunks.length > 1) {
    return markdownChunkRows(chunks).map((row) => ({ kind: "chunk", ...row }));
  }
  const document = readMarkdownDocument(contents, path);
  return document.blocks.map((block, index) => ({
    kind: "block",
    block,
    gap: markdownBlockGap(document.blocks[index - 1], block, "document"),
    definitions: document.definitions,
  }));
}

/**
 * Parse chunks as the list renders them. A document that cannot split keeps one full parse
 * and renders its blocks as rows. Images and diagrams still load near the viewport.
 */
function MarkdownPreview({
  path,
  contents,
  mark,
}: {
  path: string;
  contents: string;
  mark: ChatCitationSelector | null;
}): ReactElement {
  const theme = useAppTheme();
  const endSpace = useScreenEndSpace(theme.space.xxxl);
  const rows = useMemo(() => markdownRows(contents, path), [contents, path]);
  const document = useMemo<PassageDocument>(() => {
    const chunkRows = rows.flatMap((row) => (row.kind === "chunk" ? [row] : []));
    return chunkRows.length > 0
      ? { kind: "chunked", rows: chunkRows, revision: `file:${path}` }
      : { kind: "ready" };
  }, [path, rows]);
  const marks = useDocumentPassageMarks({
    document,
    markdown: contents,
    revision: path,
    selector: mark,
  });
  const {
    store: viewportStore,
    frameRef,
    onFrameLayout,
    onScroll: onViewportScroll,
  } = useListViewport();
  // The list opens at the row of a cited passage. A long block, such as a numbered plan, can hold
  // the passage far below its start, so the text view of the passage reports the line where it
  // starts, and the list scrolls that line into the upper part of the screen.
  const listRef = useRef<FlashListRef<MarkdownRow>>(null);
  const { start: startReveal, report: reportMark } = useListMarkReveal(frameRef);
  const startRow = marks?.startRow ?? null;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (startRow === null || list === null) return;
    startReveal(Promise.resolve(), {
      offset: () => list.getAbsoluteLastScrollOffset(),
      scrollToOffset: (offset) => list.scrollToOffset({ offset, animated: false }),
    });
  }, [startReveal, startRow]);
  const renderItem = useCallback<ListRenderItem<MarkdownRow>>(
    ({ item, index }) => {
      if (item.kind === "chunk") {
        return (
          <MarkdownChunkView
            row={item}
            revision={`file:${path}`}
            selectable
            styleForGap={styles.markdownBlock}
            highlight={marks?.kind === "chunked" ? (marks.ranges.get(index) ?? null) : null}
          />
        );
      }
      return (
        <MarkdownBlockRow
          row={item}
          marks={blockCitationMarks(marks?.kind === "ready" ? marks.marks : null, index)}
        />
      );
    },
    [marks, path],
  );
  return (
    <ViewportProvider value={viewportStore}>
      <View ref={frameRef} style={styles.fill} onLayout={onFrameLayout}>
        <MarkdownMarkRevealContext value={reportMark}>
          <FlashList
            ref={listRef}
            data={rows}
            renderItem={renderItem}
            keyExtractor={markdownRowKey}
            getItemType={markdownRowType}
            extraData={renderItem}
            initialScrollIndex={marks?.startRow ?? null}
            initialScrollIndexParams={MARK_SCROLL}
            onScroll={onViewportScroll}
            scrollEventThrottle={32}
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={[styles.document, { paddingBottom: endSpace }]}
          />
        </MarkdownMarkRevealContext>
      </View>
    </ViewportProvider>
  );
}

/** One block of a Markdown file that does not split. */
function MarkdownBlockRow({
  row,
  marks,
}: {
  row: Extract<MarkdownRow, { kind: "block" }>;
  /** The marks of a cited passage in this block, or null. */
  marks: BlockCitationMarks | null;
}): ReactElement {
  const ref = useBlockMarkReveal(marks);
  return (
    <View ref={ref} style={styles.markdownBlock(row.gap)}>
      <MarkdownBlockView block={row.block} definitions={row.definitions} selectable marks={marks} />
    </View>
  );
}

export function CodeLines({
  path,
  contents,
  mark = null,
}: {
  path: string;
  contents: string;
  /** A cited passage whose lines the view marks and scrolls to, or null. */
  mark?: ChatCitationSelector | null;
}): ReactElement {
  const theme = useAppTheme();
  const endSpace = useScreenEndSpace(theme.space.xxxl);
  // Highlighting runs per chunk, only for the rows that the list renders. A file over the desktop
  // limit shows plain text.
  const highlighted = useMemo(() => {
    const language =
      textLineCount(contents) <= HIGHLIGHT_LINE_LIMIT ? languageForFilePath(path) : null;
    return highlightLines(contents, language);
  }, [contents, path]);
  const lines = useMemo(
    () => Array.from({ length: highlighted.lineCount }, (_, index) => index),
    [highlighted.lineCount],
  );
  const numberChars = lineNumberColumnChars(highlighted.lineCount);
  const marked = useMemo(
    () => (mark === null ? null : markedLines(contents, mark)),
    [contents, mark],
  );
  useMissingPassageNotice(mark !== null && marked === null);
  const renderItem = useCallback<ListRenderItem<number>>(
    ({ item }) => (
      <CodeLineRow
        tokens={highlighted.line(item)}
        lineNumber={item + 1}
        numberChars={numberChars}
        marked={marked !== null && item >= marked.first && item <= marked.last}
      />
    ),
    [highlighted, marked, numberChars],
  );
  return (
    <View style={styles.code}>
      <FlashList
        data={lines}
        renderItem={renderItem}
        keyExtractor={lineKey}
        extraData={renderItem}
        initialScrollIndex={marked?.first ?? null}
        initialScrollIndexParams={MARK_SCROLL}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[styles.codeContent, { paddingBottom: endSpace }]}
      />
    </View>
  );
}

const lineKey = (line: number): string => String(line);

/** A marked passage starts below the top edge, so the text above it gives it context. */
const MARK_SCROLL = { viewOffset: -96 };

const styles = StyleSheet.create((theme) => ({
  fill: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    minHeight: theme.touchTarget,
    paddingLeft: theme.space.md,
    borderBottomWidth: theme.hairline,
    borderBottomColor: theme.desktop.border,
  },
  notice: { paddingHorizontal: theme.layout.screenPadding, paddingVertical: theme.space.sm },
  // The desktop code view draws on the Pierre page, with 8 points above and below the lines.
  code: { flex: 1, backgroundColor: PIERRE_COLORS[theme.scheme].background },
  codeContent: { paddingTop: theme.space.sm },
  modes: {
    paddingHorizontal: theme.layout.screenPadding,
    paddingVertical: theme.space.sm,
    borderBottomWidth: theme.hairline,
    borderBottomColor: theme.desktop.border,
  },
  document: { paddingTop: theme.space.lg },
  markdownBlock: (gap: number) => ({
    paddingTop: gap,
    paddingHorizontal: theme.layout.screenPadding,
  }),
  image: {
    flex: 1,
    padding: theme.space.lg,
    backgroundColor: theme.colors.insetFill,
  },
}));
