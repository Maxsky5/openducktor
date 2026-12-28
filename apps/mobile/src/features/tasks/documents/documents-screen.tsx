import { type NativeStackNavigationOptions, Stack, useLocalSearchParams } from "expo-router";
import { LocalImageRunnerContext } from "@openducktor/frontend-core/queries/local-image-runner";
import type { ListRenderItem } from "@shopify/flash-list";
import { memo, type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { WorkOwner } from "@/features/work-owner/work-owner-context";
import { WorkOwnerScreen } from "@/features/work-owner/work-owner-screen";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { MarkdownChunkView } from "@/rich-content/markdown/markdown-chunk-view";
import type { MarkdownChunkRow } from "@/rich-content/markdown/markdown-chunks";
import { MarkdownBlockView } from "@/rich-content/markdown/markdown-view";
import { useListViewport, ViewportProvider } from "@/rich-content/viewport/use-in-viewport";
import { useAppTheme } from "@/theme/app-theme-context";
import { ActionMenu, type ActionMenuItem } from "@/ui/action-menu";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { useScreenEndSpace } from "@/ui/screen";
import { EmptyState } from "@/ui/states";
import { FlashList } from "@/ui/flash-list";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useAnnounce } from "@/ui/use-announce";
import type { HostDocumentKey } from "./document-rows";
import {
  type DocumentBlockRow,
  type DocumentPanelState,
  documentCopyText,
  documentPanelState,
  documentMenuItems,
  formatDocumentUpdatedAt,
  type ReadableDocument,
  type WorkflowDocumentSource,
} from "./documents-panel-model";
import { useTaskDocumentSources } from "./use-task-document-sources";

/** The blocks that render with the page, so the first screen shows at once. */
const FIRST_BLOCKS = 24;
/** The blocks that each later frame adds, until the whole document shows. */
const BLOCKS_PER_FRAME = 16;

/** The Documents work view of a task: Spec Document, Implementation Plan, and QA report. */
export function DocumentsScreen(): ReactElement {
  return (
    <WorkOwnerScreen title="Documents" diffs={false}>
      {(owner) => <DocumentsContent owner={owner} />}
    </WorkOwnerScreen>
  );
}

function DocumentsContent({ owner }: { owner: WorkOwner }): ReactElement {
  if (!owner.task) {
    return (
      <>
        <Stack.Screen options={{ title: "Documents" }} />
        <EmptyState
          icon="file-text"
          title="No Task Documents"
          message="This session has no task documents. Open Documents from a task."
        />
      </>
    );
  }
  return (
    <LocalImageRunnerContext value={owner.task.runnerId}>
      <TaskDocuments owner={owner} task={owner.task} />
    </LocalImageRunnerContext>
  );
}

/**
 * The document that the link names, such as the plan of a transcript tool card. Otherwise, the
 * first document that exists, in workflow order, so the screen opens on real content.
 */
const initialDocument = (
  requested: string | string[] | undefined,
  task: NonNullable<WorkOwner["task"]>,
): HostDocumentKey | null => {
  if (requested !== undefined && !Array.isArray(requested)) return requested;
  return (
    task.taskWorkflow.definition.artifacts.find(({ id }) => task.artifactSummary[id]?.present)
      ?.id ??
    task.taskWorkflow.definition.artifacts[0]?.id ??
    null
  );
};

/**
 * The desktop document panel on a phone: a bar with the document picker and the date of the
 * last change, then the document. The navigation bar and the page share the desktop card color.
 */
function TaskDocuments({
  owner,
  task,
}: {
  owner: WorkOwner;
  task: NonNullable<WorkOwner["task"]>;
}): ReactElement {
  const theme = useAppTheme();
  const { sources, reload } = useTaskDocumentSources({
    task,
    workspaceId: owner.workspace.workspaceId,
  });
  const { document: requested } = useLocalSearchParams<{ document?: string }>();
  const [selected, setSelected] = useState<HostDocumentKey | null>(() =>
    initialDocument(requested, task),
  );
  const source = selected ? sources.get(selected) : undefined;
  const state = useMemo(() => (source ? documentPanelState(source) : null), [source]);
  const title = source?.title ?? "Document";
  const readable = state?.kind === "ready" || state?.kind === "chunked" ? state : null;
  // Selectable text tracks its place on each frame, so a document turns it on only on request.
  const [selecting, setSelecting] = useState(false);
  const toggleSelecting = useCallback(() => setSelecting((current) => !current), []);
  const options = useMemo(() => {
    const surface = { backgroundColor: theme.desktop.raised };
    const next: NativeStackNavigationOptions = {
      title: "Documents",
      headerStyle: surface,
      contentStyle: surface,
    };
    if (readable !== null) {
      next.headerRight = () => (
        <View style={styles.headerActions}>
          <IconButton
            icon="text-select"
            accessibilityLabel={selecting ? "Stop selecting text" : "Select text"}
            selected={selecting}
            onPress={toggleSelecting}
          />
          <CopyDocumentButton key={selected} title={title} document={readable} />
        </View>
      );
    }
    return next;
  }, [readable, selected, selecting, theme.desktop.raised, title, toggleSelecting]);

  if (!selected || !source || !state)
    return (
      <EmptyState
        icon="file-text"
        title={selected ? "Document Unavailable" : "No Workflow Documents"}
        message={
          selected
            ? `Artifact "${selected}" is absent from this task workflow. Open its artifacts again.`
            : "This workflow declares no documents."
        }
      />
    );

  return (
    <View style={styles.page}>
      <Stack.Screen options={options} />
      <DocumentBar
        selected={selected}
        onSelect={setSelected}
        sources={sources}
        badge={source.badge}
      />
      <View style={styles.fill}>
        <DocumentBody
          key={selected}
          state={state}
          document={selected}
          title={source.title}
          emptyMessage={source.empty}
          selectable={selecting}
          onRetry={reload}
        />
      </View>
    </View>
  );
}

function CopyDocumentButton({
  title,
  document,
}: {
  title: string;
  document: ReadableDocument;
}): ReactElement {
  const { copyText, copyPreparedText } = useClipboardCopy();
  const activeCopy = useRef<AbortController | null>(null);
  const [copying, setCopying] = useState(false);
  useEffect(() => () => activeCopy.current?.abort(), []);

  const copy = (): void => {
    const notice = { copied: `${title} copied`, failed: "Could not copy document" };
    if (document.kind === "ready") {
      void copyText(document.markdown, notice);
      return;
    }
    if (activeCopy.current) return;
    const operation = new AbortController();
    activeCopy.current = operation;
    setCopying(true);
    void copyPreparedText(
      () => documentCopyText(document, operation.signal),
      notice,
      operation.signal,
    ).finally(() => {
      activeCopy.current = null;
      if (!operation.signal.aborted) setCopying(false);
    });
  };

  return (
    <IconButton
      icon={copying ? "hourglass" : "copy"}
      accessibilityLabel={copying ? `Preparing to copy the ${title}` : `Copy the ${title}`}
      disabled={copying}
      onPress={copy}
    />
  );
}

/** The document picker and the date of the last change, as the desktop panel header. */
function DocumentBar({
  selected,
  onSelect,
  sources,
  badge,
}: {
  selected: HostDocumentKey;
  onSelect: (document: HostDocumentKey) => void;
  sources: ReadonlyMap<HostDocumentKey, WorkflowDocumentSource>;
  badge: WorkflowDocumentSource["badge"];
}): ReactElement {
  const theme = useAppTheme();
  const title = sources.get(selected)!.title;
  const items = useMemo<ActionMenuItem[]>(
    () => documentMenuItems(sources, selected),
    [selected, sources],
  );
  const select = useCallback(
    (id: string) => {
      if (sources.has(id)) onSelect(id);
    },
    [onSelect, sources],
  );
  const updated = formatDocumentUpdatedAt(sources.get(selected)!.updatedAt);
  return (
    <View style={styles.bar}>
      <View style={styles.picker}>
        <ActionMenu title="Documents" items={items} onSelect={select}>
          <Touchable
            feedback="highlight"
            radius={theme.radius.sm}
            accessibilityRole="button"
            accessibilityLabel={`${title}, change document`}
            accessibilityHint="Opens the list of task documents."
            style={styles.trigger}
          >
            <Text variant="title3" numberOfLines={1} style={styles.title}>
              {title}
            </Text>
            <Icon name="chevron-down" size={16} colorValue={theme.desktop.mutedForeground} />
          </Touchable>
        </ActionMenu>
      </View>
      <View style={styles.meta}>
        {badge ? <Badge label={badge.label} tone={badge.tone} /> : null}
        <Text
          variant="footnote"
          tabular
          numberOfLines={1}
          style={styles.muted}
          accessibilityLabel={updated ? `Updated ${updated}` : "Not set"}
        >
          {updated ?? "Not set"}
        </Text>
      </View>
    </View>
  );
}

/** The selected document, or its loading, error, or empty text, as the desktop panel body. */
function DocumentBody({
  state,
  document,
  title,
  emptyMessage,
  selectable,
  onRetry,
}: {
  state: DocumentPanelState;
  document: HostDocumentKey;
  title: string;
  emptyMessage: string;
  selectable: boolean;
  onRetry: (document: HostDocumentKey) => void;
}): ReactElement {
  useAnnounce(state.kind === "error" ? state.message : null);
  switch (state.kind) {
    case "loading":
      return (
        <View style={styles.message}>
          <Text variant="callout" style={styles.muted}>
            Loading document...
          </Text>
        </View>
      );
    case "error":
      return (
        <View style={styles.message} accessibilityLiveRegion="polite">
          <Text variant="callout" style={styles.error} selectable>
            {state.message}
          </Text>
          <Button
            label="Try Again"
            icon="refresh"
            size="sm"
            variant="outline"
            accessibilityLabel={`Read the ${title} again`}
            onPress={() => onRetry(document)}
          />
        </View>
      );
    case "empty":
      return (
        <View style={styles.message}>
          <Text variant="callout" style={styles.muted}>
            {emptyMessage}
          </Text>
        </View>
      );
    case "ready":
    case "chunked":
      // Another document mounts a new page, which renders from its first block again.
      return <DocumentPage key={document} document={state} selectable={selectable} />;
  }
}

/**
 * The number of blocks to render: the first screen at once, then more on each frame until the
 * document is complete.
 */
const useProgressiveCount = (total: number): number => {
  const [count, setCount] = useState(() => Math.min(total, FIRST_BLOCKS));
  useEffect(() => {
    if (count >= total) return;
    const frame = requestAnimationFrame(() =>
      setCount((current) => Math.min(total, current + BLOCKS_PER_FRAME)),
    );
    return () => cancelAnimationFrame(frame);
  }, [count, total]);
  return Math.min(count, total);
};

/**
 * Long documents that split render and parse their chunks near the viewport. Other documents
 * mount their blocks over several frames, then scroll on the UI thread.
 *
 * On Android, each selectable text finds its place in the window on every frame. While the
 * reader selects text, the blocks out of view leave the native view tree, so only the blocks in
 * view pay that cost.
 */
function DocumentPage({
  document,
  selectable,
}: {
  document: ReadableDocument;
  selectable: boolean;
}): ReactElement {
  const theme = useAppTheme();
  const endSpace = useScreenEndSpace(theme.space.huge);
  // Document images and isolated pages load near this viewport.
  const {
    store: viewportStore,
    frameRef,
    onFrameLayout,
    onScroll: onViewportScroll,
  } = useListViewport();
  const shown = useProgressiveCount(document.kind === "ready" ? document.rows.length : 0);
  const revision = document.kind === "chunked" ? document.revision : "";
  const renderChunk = useCallback<ListRenderItem<MarkdownChunkRow>>(
    ({ item }) => (
      <MarkdownChunkView
        row={item}
        revision={revision}
        selectable={selectable}
        styleForGap={styles.block}
      />
    ),
    [revision, selectable],
  );
  const contentStyle = [styles.content, { paddingBottom: endSpace }];
  return (
    <ViewportProvider value={viewportStore}>
      <View ref={frameRef} style={styles.fill} onLayout={onFrameLayout}>
        {document.kind === "chunked" ? (
          <FlashList
            data={document.rows}
            renderItem={renderChunk}
            keyExtractor={documentChunkKey}
            extraData={renderChunk}
            onScroll={onViewportScroll}
            scrollEventThrottle={32}
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={contentStyle}
          />
        ) : (
          <ScrollView
            removeClippedSubviews={selectable}
            onScroll={onViewportScroll}
            scrollEventThrottle={32}
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={contentStyle}
          >
            {/* Every block stays mounted, so a scroll runs on the UI thread alone. */}
            {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list */}
            {document.rows.slice(0, shown).map((row) => (
              <DocumentBlock key={row.key} row={row} selectable={selectable} />
            ))}
          </ScrollView>
        )}
      </View>
    </ViewportProvider>
  );
}

const documentChunkKey = (row: MarkdownChunkRow): string => String(row.chunk.start);

const DocumentBlock = memo(function DocumentBlock({
  row,
  selectable,
}: {
  row: DocumentBlockRow;
  selectable: boolean;
}) {
  return (
    <View style={styles.block(row.gap)}>
      <MarkdownBlockView block={row.block} definitions={row.definitions} selectable={selectable} />
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, backgroundColor: theme.desktop.raised },
  headerActions: { flexDirection: "row", alignItems: "center", gap: theme.space.xs },
  fill: { flex: 1 },
  // `border-b py-2 pr-3 pl-2`: the picker inset leaves the title on the page text edge.
  bar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.md,
    paddingLeft: theme.layout.screenPadding - theme.space.sm,
    paddingRight: theme.layout.screenPadding,
    paddingVertical: theme.space.xs,
    borderBottomWidth: theme.hairline,
    borderBottomColor: theme.desktop.border,
  },
  picker: { flexShrink: 1, minWidth: 0 },
  trigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: theme.touchTarget,
    paddingHorizontal: theme.space.sm,
  },
  title: { flexShrink: 1, color: theme.desktop.foreground },
  meta: { flexDirection: "row", alignItems: "center", gap: theme.space.sm, flexShrink: 0 },
  muted: { color: theme.desktop.mutedForeground },
  error: { color: theme.desktop.destructive },
  // `p-4` around the body text.
  message: {
    width: "100%",
    maxWidth: theme.layout.readableWidth,
    alignSelf: "center",
    alignItems: "flex-start",
    gap: theme.space.md,
    padding: theme.layout.screenPadding,
  },
  content: { paddingTop: theme.layout.screenPadding },
  block: (gap: number) => ({
    width: "100%",
    maxWidth: theme.layout.readableWidth,
    alignSelf: "center",
    paddingTop: gap,
    paddingHorizontal: theme.layout.screenPadding,
  }),
}));
