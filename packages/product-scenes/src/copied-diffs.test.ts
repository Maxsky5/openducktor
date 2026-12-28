import { describe, expect, test } from "bun:test";
import { fileTree } from "./replicas/studio/file-tree";
import { SEARCH_FILES } from "./replicas/studio/GitPanel";
import { REVIEW_COMMENT_TEXT } from "./replicas/studio/ReviewComment";
import { FIXED_FILES } from "./sample/studio";
import { importProduct, readProductWords } from "./test-support/product-source";

const PANEL = "packages/frontend/src/components/features/agents/agent-studio-git-panel";

/** A row of the app: a file, or a folder with its totals. */
type ListRow = {
  kind: "file" | "directory";
  depth: number;
  name: { text: string };
  fileCount?: number;
};
type Match = { diff: { file: string }; ranges: readonly [] };
/** A level of the tree: each node is a file row, or a folder row with its own level. */
type Tree = readonly { kind: ListRow["kind"] }[];

// SAFETY: file-list-rows.ts exports these functions, and a missing export fails the test.
const { buildFileTree, flattenFileTree } = await importProduct<{
  buildFileTree: (matches: readonly Match[]) => Tree;
  flattenFileTree: (tree: Tree, closed: ReadonlySet<string>) => ListRow[];
}>(`${PANEL}/file-list-rows.ts`);

/** The rows that the app shows for `paths`, with every folder open. */
const appRows = (paths: readonly string[]) =>
  flattenFileTree(
    buildFileTree(paths.map((file) => ({ diff: { file }, ranges: [] }))),
    new Set(),
  ).map(({ kind, depth, name, fileCount }) =>
    kind === "file"
      ? { kind, depth, name: name.text }
      : { kind: "folder", depth, name: name.text, fileCount },
  );

/** The rows that the replica shows for `paths` while the files of `shown` show. */
const replicaRows = (paths: readonly string[], shown = paths) =>
  fileTree(paths, new Set(shown)).flatMap((row) => {
    if (row.kind === "file") {
      const name = row.path.slice(row.path.lastIndexOf("/") + 1);
      return shown.includes(row.path) ? [{ kind: "file", depth: row.depth, name }] : [];
    }
    const { kind, depth, name, fileCount, hidden } = row;
    return hidden ? [] : [{ kind, depth, name, fileCount }];
  });

const SAMPLE = FIXED_FILES.map((file) => file.path);
/** Files at the root, a folder that joins its only folder, and a folder with both. */
const NESTED = ["package.json", "docs/guide/keys/search.md", "src/app/shell.tsx", "src/main.ts"];

describe("the changed files of the Diffs tab copied from the app", () => {
  test.each([{ paths: SAMPLE }, { paths: NESTED }])("the tree of $paths", ({ paths }) => {
    // The files of a turn land one after the other.
    for (let count = 1; count <= paths.length; count += 1) {
      const shown = paths.slice(0, count);
      expect<object[]>(replicaRows(paths, shown)).toEqual(appRows(shown));
    }
  });

  test("the list has the search field of the app", async () => {
    const header = await readProductWords([`${PANEL}/file-list-header.tsx`]);
    expect(header).toContain(`placeholder="${SEARCH_FILES}"`);
  });

  test("a comment on the diff has the words of the app", async () => {
    const words = await readProductWords([
      `${PANEL}/file-diff-comments.tsx`,
      "packages/frontend/src/features/feedback/comment-card.tsx",
    ]);
    const shown = [
      `placeholder = "${REVIEW_COMMENT_TEXT.placeholder}"`,
      `target="${REVIEW_COMMENT_TEXT.new}"`,
      `target="${REVIEW_COMMENT_TEXT.saved}"`,
      `statusLabel={sending ? "Sending" : "${REVIEW_COMMENT_TEXT.pending}"}`,
      `submitLabel="${REVIEW_COMMENT_TEXT.submit}"`,
      `/> ${REVIEW_COMMENT_TEXT.edit} </Button>`,
      `/> ${REVIEW_COMMENT_TEXT.remove} </Button>`,
    ];
    for (const word of shown) expect(words).toContain(word);
  });
});
