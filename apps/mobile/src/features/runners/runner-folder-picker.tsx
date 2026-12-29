import type { DirectoryEntry, DirectoryListing } from "@openducktor/contracts";
import { directoryListingQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState, useCallback } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Badge } from "@/ui/badge";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { FlashList } from "@/ui/flash-list";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { ListRow } from "@/ui/surfaces";
import { Text } from "@/ui/text";
import { SheetActions } from "./editor-sheet";

const GitBadge = () => <Badge label="Git repo" tone="success" icon="git-branch" />;

function FolderRow({
  entry,
  disabled,
  onOpen,
}: {
  entry: DirectoryEntry;
  disabled: boolean;
  onOpen(path: string): void;
}) {
  return (
    <ListRow
      title={entry.name}
      titleLines={1}
      disabled={disabled}
      leading={<Icon name="folder" size={18} color="tint" />}
      trailing={entry.isGitRepo ? <GitBadge /> : null}
      accessory="chevron"
      onPress={() => onOpen(entry.path)}
      accessibilityLabel={entry.name}
      accessibilityHint={entry.isGitRepo ? "Open this Git repository folder." : "Open this folder."}
    />
  );
}

/** The open folder, with the ways to the home folder, to its parent, and to the hidden folders. */
function FolderBar({
  listing,
  requireGitRepo,
  showHidden,
  disabled,
  onHome,
  onOpen,
  onToggleHidden,
}: {
  listing: DirectoryListing | undefined;
  requireGitRepo: boolean;
  showHidden: boolean;
  disabled: boolean;
  onHome: () => void;
  onOpen: (path: string) => void;
  onToggleHidden: () => void;
}) {
  const parentPath = listing?.parentPath;
  return (
    <View style={styles.actions}>
      <IconButton
        icon="house"
        variant="outline"
        accessibilityLabel="Home folder"
        disabled={disabled}
        onPress={onHome}
      />
      <IconButton
        icon="arrow-up"
        variant="outline"
        accessibilityLabel="Parent folder"
        disabled={disabled || !parentPath}
        onPress={() => parentPath && onOpen(parentPath)}
      />
      <View style={styles.folder}>
        <Text variant="monoSmall" numberOfLines={1} ellipsizeMode="head">
          {listing?.currentPath}
        </Text>
        {requireGitRepo ? (
          <Text
            variant="footnote"
            tone={listing?.currentPathIsGitRepo ? "green" : "tertiary"}
            numberOfLines={1}
          >
            {listing?.currentPathIsGitRepo ? "Git repository" : "Choose a Git repository."}
          </Text>
        ) : null}
      </View>
      <IconButton
        icon={showHidden ? "eye" : "eye-off"}
        variant="outline"
        accessibilityLabel="Show hidden folders"
        selected={showHidden}
        onPress={onToggleHidden}
      />
    </View>
  );
}

export type RunnerFolderPickerProps = {
  visible: boolean;
  runnerId: string;
  title: string;
  /** What the choice changes, above the folders. */
  description?: string;
  confirmLabel: string;
  requireGitRepo: boolean;
  /** The folder that shows first. Without it, the picker opens the home folder of the runner. */
  initialPath?: string | undefined;
  /** True while the choice saves. The picker then stays open. */
  pending?: boolean;
  /** Why the choice did not save. */
  error?: string | null;
  onSelect: (path: string) => void;
  onClose: () => void;
};

export function RunnerFolderPicker({
  visible,
  runnerId,
  title,
  description,
  confirmLabel,
  requireGitRepo,
  initialPath,
  pending = false,
  error,
  onSelect,
  onClose,
}: RunnerFolderPickerProps) {
  /** The folder that the user opened. A missing path is the home folder of the runner. */
  const [opened, setOpened] = useState<{ path?: string } | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const folder = opened ? opened.path : initialPath;
  // The open folder stays until the next one is read, so the sheet never goes back to a spinner.
  const query = useQuery({
    ...directoryListingQueryOptions(visible ? runnerId : null, folder),
    placeholderData: keepPreviousData,
  });
  const { data } = query;
  const busy = pending || query.isPlaceholderData;
  const openFolder = useCallback((path: string) => setOpened({ path }), []);
  const renderFolder = useCallback(
    ({ item }: { item: DirectoryEntry }) => (
      <FolderRow entry={item} disabled={busy} onOpen={openFolder} />
    ),
    [openFolder, busy],
  );
  const canSelect = !!data && !busy && !query.error;
  return (
    <InPlaceSheet
      visible={visible}
      title={title}
      intro={
        description ? (
          <Text variant="subhead" tone="tertiary">
            {description}
          </Text>
        ) : null
      }
      scrolls={false}
      dismissible={!pending}
      closeControl={false}
      onClose={onClose}
      onDismiss={() => {
        setOpened(null);
        setShowHidden(false);
      }}
      loading={query.isPending}
      loadingLabel="Reading folders"
      footer={
        <SheetActions
          label={confirmLabel}
          icon="folder-open"
          pending={pending}
          onSubmit={
            canSelect && (data.currentPathIsGitRepo || !requireGitRepo)
              ? () => onSelect(data.currentPath)
              : null
          }
          onCancel={onClose}
        />
      }
    >
      <View style={styles.controls}>
        {query.error ? (
          <Callout
            tone="destructive"
            title="Folder unavailable"
            message={query.error.message}
            action={
              <Button
                icon="refresh"
                label="Retry"
                size="sm"
                variant="gray"
                onPress={() => void query.refetch()}
              />
            }
          />
        ) : null}
        {error ? (
          <Callout tone="destructive" title="The folder did not change" message={error} />
        ) : null}
        <FolderBar
          listing={data}
          requireGitRepo={requireGitRepo}
          showHidden={showHidden}
          disabled={busy}
          onHome={() => setOpened({})}
          onOpen={openFolder}
          onToggleHidden={() => setShowHidden((shown) => !shown)}
        />
      </View>
      {data ? (
        <FlashList
          key={data.currentPath}
          data={data.entries.filter(
            (item) => item.isDirectory && (showHidden || !item.name.startsWith(".")),
          )}
          keyExtractor={(item) => item.path}
          renderItem={renderFolder}
        />
      ) : null}
    </InPlaceSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  controls: {
    gap: theme.space.md,
    paddingHorizontal: theme.layout.screenPadding,
    paddingBottom: theme.space.sm,
  },
  actions: { flexDirection: "row", alignItems: "center", gap: theme.space.xs },
  folder: { flex: 1, minWidth: 0, paddingHorizontal: theme.space.xs },
}));
