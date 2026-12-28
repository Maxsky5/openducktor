import type { DirectoryEntry } from "@openducktor/contracts";
import { directoryListingQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import { useQuery } from "@tanstack/react-query";
import { useState, useCallback } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { FlashList } from "@/ui/flash-list";
import { IconButton } from "@/ui/icon-button";
import { ListRow } from "@/ui/surfaces";
import { Text } from "@/ui/text";

function FolderRow({ entry, onOpen }: { entry: DirectoryEntry; onOpen(path: string): void }) {
  return (
    <ListRow
      title={entry.name}
      onPress={() => onOpen(entry.path)}
      accessibilityLabel={entry.name}
      accessibilityHint={entry.isGitRepo ? "Open this Git repository folder." : "Open this folder."}
      meta={
        entry.isGitRepo ? (
          <Text variant="footnote" tone="secondary">
            Git repository
          </Text>
        ) : null
      }
    />
  );
}

export function RunnerFolderPicker({
  visible,
  runnerId,
  name,
  clone,
  onSelect,
  onClose,
}: {
  visible: boolean;
  runnerId: string;
  name: string;
  clone: boolean;
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  const [folder, setFolder] = useState<string>();
  const [showHidden, setShowHidden] = useState(false);
  const query = useQuery(directoryListingQueryOptions(visible ? runnerId : null, folder));
  const { data } = query;
  const renderFolder = useCallback(
    ({ item }: { item: DirectoryEntry }) => <FolderRow entry={item} onOpen={setFolder} />,
    [],
  );
  return (
    <InPlaceSheet
      visible={visible}
      title={`Folders on ${name}`}
      scrolls={false}
      onClose={onClose}
      onDismiss={() => setShowHidden(false)}
      loading={query.isPending}
      loadingLabel="Reading folders"
    >
      <View style={styles.body}>
        {query.error ? (
          <Callout
            tone="destructive"
            title="Folder unavailable"
            message={query.error.message}
            action={<Button label="Retry" onPress={() => void query.refetch()} />}
          />
        ) : null}
        <View style={styles.actions}>
          <Button size="sm" label="Home" variant="outline" onPress={() => setFolder(undefined)} />
          {data?.parentPath ? (
            <Button
              size="sm"
              variant="outline"
              label="Parent folder"
              onPress={() => setFolder(data.parentPath ?? undefined)}
            />
          ) : null}
          <IconButton
            icon={showHidden ? "eye" : "eye-off"}
            accessibilityLabel="Show hidden folders"
            selected={showHidden}
            color={showHidden ? "tint" : "secondaryLabel"}
            onPress={() => setShowHidden((shown) => !shown)}
          />
        </View>
        {data ? (
          <>
            <Text selectable variant="monoSmall">
              {data.currentPath}
            </Text>
            {clone || data.currentPathIsGitRepo ? null : (
              <Text tone="secondary" variant="footnote">
                Choose a Git repository.
              </Text>
            )}
            <Button
              label={clone ? "Use this parent folder" : "Choose this folder"}
              disabled={!!query.error || (!clone && !data.currentPathIsGitRepo)}
              onPress={() => onSelect(data.currentPath)}
            />
            <FlashList
              data={data.entries.filter(
                (item) => item.isDirectory && (showHidden || !item.name.startsWith(".")),
              )}
              keyExtractor={(item) => item.path}
              renderItem={renderFolder}
            />
          </>
        ) : null}
      </View>
    </InPlaceSheet>
  );
}
const styles = StyleSheet.create((theme) => ({
  body: { flex: 1, gap: theme.space.md },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: theme.space.sm },
}));
