import type { ChatLinkedFile } from "@openducktor/frontend-core/sessions/messages/chat-file-link";

/** The label of a file tab: the file name, and the parent folder when two tabs show one name. */
export type FileTabLabel = { name: string; folder: string | null };

const lastSegment = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

const parentFolder = (file: ChatLinkedFile): string => {
  const slash = file.relativePath.lastIndexOf("/");
  if (slash > 0) return lastSegment(file.relativePath.slice(0, slash));
  // A Windows root path uses backslashes.
  const root = file.rootPath.replace(/[\\/]$/, "");
  return root.slice(Math.max(root.lastIndexOf("/"), root.lastIndexOf("\\")) + 1);
};

/** The labels of the file tabs of an owner, by entry ID. */
export const fileTabLabels = (
  entries: readonly { id: string; file: ChatLinkedFile }[],
): ReadonlyMap<string, FileTabLabel> => {
  const nameCounts = new Map<string, number>();
  for (const entry of entries) {
    const name = lastSegment(entry.file.relativePath);
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  return new Map(
    entries.map((entry) => {
      const name = lastSegment(entry.file.relativePath);
      const folder = (nameCounts.get(name) ?? 0) > 1 ? parentFolder(entry.file) : null;
      return [entry.id, { name, folder }];
    }),
  );
};
