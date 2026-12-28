// The changed files of the Diffs tab: the tree of GitPanel.tsx. A step shows a file or changes its
// lines, and the folder rows and the totals follow. The number of a count climbs, as countTo of
// motion/text.ts moves it.
import { all, data, must } from "../../motion/dom";
import { growIn, pop } from "../../motion/effects";
import type { Scene } from "../../motion/scene";
import { countUp } from "../../motion/text";
import { fileTree, type Lines, lineTotals } from "./file-tree";
import type { GitFile } from "./model";

const LINE_PREFIX = { add: "+", del: "-" } as const;

/** The file list in the Diffs tab `git`, which a scene can replace while it runs. */
export function fileList(scene: Scene, git: () => HTMLElement) {
  /** The lines that a row shows, or shows at the end of its count, by the path of its file. */
  const lines = new Map<string, Lines>();
  const items = (): HTMLElement[] => all(git(), "[data-file]");
  const item = (path: string): HTMLElement => must(git(), `[data-file="${path}"]`);
  const shownPaths = (): string[] =>
    items()
      .filter((row) => !row.hidden)
      .map((row) => data(row, "file"));

  const read = (row: HTMLElement, kind: keyof Lines): number =>
    Number(must(row, `[data-${kind}]`).textContent.slice(1));
  const linesOf = (path: string): Lines => {
    const row = item(path);
    return lines.get(path) ?? { add: read(row, "add"), del: read(row, "del") };
  };

  /** Shows a count of lines. A count of zero hides, as the product hides it. */
  const setLines = (row: HTMLElement, { add, del }: Lines): void => {
    for (const [kind, value] of [["add", add] as const, ["del", del] as const]) {
      const count = must(row, `[data-${kind}]`);
      count.textContent = `${LINE_PREFIX[kind]}${value}`;
      count.hidden = value === 0;
    }
  };
  const folderLines = (folder: string): Lines =>
    lineTotals(
      shownPaths()
        .filter((path) => path.startsWith(`${folder}/`))
        .map(linesOf),
    );

  /**
   * The folder rows follow the files that show: their places, their names, and their counts. The
   * lines of a folder in `climbing` climb to their new value. Returns the rows that just showed.
   */
  const sync = (climbing: (folder: string) => boolean = () => false): HTMLElement[] => {
    const appeared: HTMLElement[] = [];
    const paths = items().map((row) => data(row, "file"));
    for (const row of fileTree(paths, new Set(shownPaths()))) {
      const isFolder = row.kind === "folder";
      const element = isFolder ? must(git(), `[data-folder="${row.path}"]`) : item(row.path);
      must(element, "[data-file-line]").style.setProperty("--depth", `${row.depth}`);
      if (!isFolder) continue;
      if (element.hidden && !row.hidden) appeared.push(element);
      element.hidden = row.hidden;
      must(element, "[data-folder-name]").textContent = row.name;
      must(element, "[data-folder-count]").textContent = `${row.fileCount}`;
      const total = folderLines(row.path);
      if (climbing(row.path)) {
        const add = must(element, "[data-add]");
        scene.run(countUp(add, total.add, { prefix: "+" }));
      } else setLines(element, total);
    }
    return appeared;
  };

  const setFile = (file: GitFile): void => {
    lines.set(file.path, file);
    setLines(item(file.path), file);
    sync();
  };

  /** Build time: only the files of `paths` show. */
  const show = (paths: readonly string[]): void => {
    for (const row of items()) row.hidden = !paths.includes(data(row, "file"));
    sync();
  };

  /** Counts the added lines of a file from its current value, and those of its folders. */
  const fileLines = (path: string, to: number, at: number): void =>
    scene.at(at, () => {
      lines.set(path, { ...linesOf(path), add: to });
      const add = must(item(path), "[data-add]");
      scene.run(countUp(add, to, { prefix: "+" }));
      scene.run(pop(add, 1.25).duration(0.16));
      sync((folder) => path.startsWith(`${folder}/`));
    });

  /** A file shows in its place in the tree, with the folder rows that it opens. */
  const land = (path: string): void => {
    const row = item(path);
    row.hidden = false;
    for (const element of [...sync(), row]) scene.run(growIn(element, 0.35));
  };

  /** The changed lines of each file that shows. */
  const shownLines = (): Lines[] => shownPaths().map(linesOf);

  return { item, shownPaths, shownLines, setFile, show, fileLines, land };
}
