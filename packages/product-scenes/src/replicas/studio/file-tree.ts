// The tree of the changed files in the Diffs tab: file-list-rows.ts of agent-studio-git-panel, with
// every folder open. The folders of a level come before its files, in the order of their names. A
// folder that holds only one folder joins it in one row, such as `src/search`.
import type { GitFile } from "./model";

/** The row of a folder. A joined folder hides, and the row under it shows its name. */
export type FolderRow = {
  kind: "folder";
  path: string;
  /** The name of the row, with the names of the folders that join it. */
  name: string;
  depth: number;
  /** No shown file is in the folder, or the folder joins its only folder. */
  hidden: boolean;
  fileCount: number;
};
/** The row of a file. `file` is its path. */
type FileRow = { kind: "file"; path: string; depth: number };

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** Whether `path` is in `folder` or in one of its folders. */
const isIn = (path: string, folder: string): boolean =>
  folder === "" || path.startsWith(`${folder}/`);

/** The folders above `path`, outermost first. */
function foldersOf(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

const byName = (left: string, right: string): number => nameOf(left).localeCompare(nameOf(right));

/** Every folder and every file of `paths`, depth first. */
function order(paths: readonly string[], folder = ""): string[] {
  const inside = paths.filter((path) => isIn(path, folder));
  const files = inside.filter((path) => parentOf(path) === folder).toSorted(byName);
  const depth = folder === "" ? 0 : folder.split("/").length;
  const folders = new Set(
    inside.flatMap((path) => foldersOf(path)[depth] ?? []).filter((path) => path !== folder),
  );
  return [
    ...[...folders].toSorted(byName).flatMap((child) => [child, ...order(paths, child)]),
    ...files,
  ];
}

/**
 * The rows of `paths` while only the files of `shown` show, as when the files of a turn land one
 * after the other. Each folder of `paths` has its row, so the rows keep their elements.
 */
export function fileTree(
  paths: readonly string[],
  shown: ReadonlySet<string> = new Set(paths),
): (FolderRow | FileRow)[] {
  const visible = paths.filter((path) => shown.has(path));
  const isShownFolder = (folder: string): boolean => {
    const inside = visible.filter((path) => isIn(path, folder));
    const children = new Set(
      inside.map((path) => path.slice(folder.length + 1).split("/")[0] ?? ""),
    );
    const [only] = children;
    const joins = children.size === 1 && !visible.includes(`${folder}/${only}`);
    return inside.length > 0 && !joins;
  };
  const shownAbove = (path: string): string[] => foldersOf(path).filter(isShownFolder);
  const files = new Set(paths);
  return order(paths).map((path) => {
    const above = shownAbove(path);
    const depth = above.length;
    if (files.has(path)) return { kind: "file", path, depth };
    const parent = above.at(-1);
    return {
      kind: "folder",
      path,
      name: parent === undefined ? path : path.slice(parent.length + 1),
      depth,
      hidden: !isShownFolder(path),
      fileCount: visible.filter((file) => isIn(file, path)).length,
    };
  });
}

/** The added and the removed lines of a file, of a folder, or of the whole list. */
export type Lines = Pick<GitFile, "add" | "del">;

/** The sum of the added and the removed lines of `files`. */
export function lineTotals(files: readonly Lines[]): Lines {
  return {
    add: files.reduce((sum, file) => sum + file.add, 0),
    del: files.reduce((sum, file) => sum + file.del, 0),
  };
}
