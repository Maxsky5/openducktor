// The Diffs tab of agent-studio-git-panel: the header of GitHeader.tsx, the toolbar of
// file-list-header.tsx with the file search, the line totals, and the view toggles, then the changed
// files in the tree view. A folder row shows its count of files and its lines
// (file-list-directory-row.tsx). Each file shows the icon of its type and the letter of its change,
// as file-diff-entry.tsx does. Without files it shows empty-diff-state.tsx. A scene flips data-git
// when the first file lands, and file-list.ts keeps the folder rows.
import {
  ChevronDown,
  ChevronRight,
  FolderGit2,
  List,
  ListTree,
  MessageSquare,
  Search,
  SquareSplitHorizontal,
  TextAlignJustify,
} from "lucide-react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { fileTree, type FolderRow, lineTotals } from "./file-tree";
import { GitHeader } from "./GitHeader";
import type { GitFile } from "./model";
import "./GitPanel.css";

type GitPanelProps = {
  files: readonly GitFile[];
  /** The commits of the task branch that the target branch does not have, and that a push sends. */
  ahead: number;
  /** The commits of the target branch that the task branch does not have. */
  behind?: number;
  /** The commits that a push sends. A branch without a remote branch shows no count. */
  push?: number;
  /** The task has a pull request, so Detect PR does not show. */
  pullRequest?: boolean;
  /** The diff under each open file. */
  diff?: ReactNode;
  /** The branch of the session and its target branch. The default is the sample task. */
  branches?: { current: string; target: string };
  /** The panel offers Detect PR, as the panel of a task does. */
  detect?: boolean;
  /** The number of files that the next commit takes. */
  uncommitted?: number;
  /** The text of the list without files, from emptyDiffCopy of empty-diff-copy.ts. */
  empty?: { title: string; description?: string };
};

/** The empty text of a task worktree before the agent edits a file. */
const NO_CHANGES = {
  title: "No changes detected",
  description: "File modifications will appear here once the agent starts editing.",
};

/** The letter of each file change: FILE_STATUS_LETTER of agent-studio-git-panel/constants.ts. */
export const FILE_STATUS_LETTERS = {
  added: "A",
  modified: "M",
} as const satisfies Record<GitFile["type"], string>;

/** The placeholder of the file search. */
export const SEARCH_FILES = "Search files";

/** The indent of a row: 1rem for each folder row above it. */
const atDepth = (depth: number): CSSProperties & { "--depth": number } => ({ "--depth": depth });

/** The lines that a file or a folder adds and removes. A count of zero hides. */
function LineCounts({ add, del }: { add: number; del: number }): ReactElement {
  return (
    <>
      <span className="st-file-add" hidden={add === 0} data-add="">
        +{add}
      </span>
      <span className="st-file-del" hidden={del === 0} data-del="">
        -{del}
      </span>
    </>
  );
}

function FolderItem({ row, files }: { row: FolderRow; files: readonly GitFile[] }): ReactElement {
  const inside = files.filter((file) => file.path.startsWith(`${row.path}/`));
  return (
    <div className="st-folder" hidden={row.hidden} data-folder={row.path}>
      <div className="st-file" style={atDepth(row.depth)} data-file-line="">
        <ChevronDown className="i12" />
        <span className="st-folder-name" data-folder-name="">
          {row.name}
        </span>
        <span className="st-folder-count" data-folder-count="">
          {row.fileCount}
        </span>
        <span className="st-file-stats st-stats">
          <LineCounts {...lineTotals(inside)} />
        </span>
      </div>
    </div>
  );
}

function FileItem({
  file,
  depth,
  diff,
}: {
  file: GitFile;
  depth: number;
  diff: ReactNode;
}): ReactElement {
  return (
    <div className="st-file-item" data-file={file.path}>
      <div className="st-file" style={atDepth(depth)} data-file-line="">
        {file.open ? <ChevronDown className="i12" /> : <ChevronRight className="i12" />}
        <FileTypeIcon path={file.path} className="st-file-icon" />
        <b className="st-file-name">{file.path.slice(file.path.lastIndexOf("/") + 1)}</b>
        <span className="st-file-stats">
          <span className="st-note-pill" hidden={!file.comments} data-note-pill="">
            <MessageSquare className="i12" />
            <span data-note-count="">{file.comments ?? 0}</span>
          </span>
          <span className="st-stats">
            <span className="st-file-letter" data-change={file.type}>
              {FILE_STATUS_LETTERS[file.type]}
            </span>
            <LineCounts add={file.add} del={file.del} />
          </span>
        </span>
      </div>
      {file.open && diff}
    </div>
  );
}

/** The toolbar of the list: the file search, the totals, the tree view, and the unified diffs. */
function FileListHeader({ files }: { files: readonly GitFile[] }): ReactElement {
  const totals = lineTotals(files);
  return (
    <div className="st-files-head">
      <span className="st-files-search">
        <Search />
        {SEARCH_FILES}
      </span>
      <span className="st-totals">
        <span className="st-file-add" data-total-add="">
          +{totals.add}
        </span>
        <span className="st-file-del" hidden={totals.del === 0} data-total-del="">
          -{totals.del}
        </span>
      </span>
      <span className="st-diff-style">
        <span data-active="">
          <ListTree className="i12" />
        </span>
        <span>
          <List className="i12" />
        </span>
      </span>
      <span className="st-diff-style">
        <span>
          <SquareSplitHorizontal className="i12" />
        </span>
        <span data-active="">
          <TextAlignJustify className="i12" />
        </span>
      </span>
    </div>
  );
}

/** The rows of the tree. A folder that joins its only folder keeps a hidden row. */
function FileRows({ files, diff }: { files: readonly GitFile[]; diff: ReactNode }): ReactNode {
  const byFile = new Map(files.map((file) => [file.path, file]));
  return fileTree(files.map((file) => file.path)).map((row) => {
    if (row.kind === "folder") return <FolderItem row={row} files={files} key={row.path} />;
    const file = byFile.get(row.path);
    if (!file) throw new Error(`The tree has the file ${row.path} without its changes.`);
    return <FileItem file={file} depth={row.depth} diff={diff} key={row.path} />;
  });
}

export function GitPanel({
  files,
  ahead,
  behind = 0,
  push = ahead,
  pullRequest = false,
  diff,
  branches,
  detect,
  uncommitted,
  empty = NO_CHANGES,
}: GitPanelProps): ReactElement {
  return (
    <div className="st-git" data-panel="diffs" data-git={files.length > 0 ? "filled" : "empty"}>
      <GitHeader
        counts={{ ahead, behind, push }}
        branches={branches}
        detect={detect}
        uncommitted={uncommitted}
        files={files.length}
        pullRequest={pullRequest}
      />
      <div className="st-git-empty">
        <span>
          <FolderGit2 className="i20" />
        </span>
        <b>{empty.title}</b>
        {empty.description && <small>{empty.description}</small>}
      </div>
      <FileListHeader files={files} />
      <div className="st-files" data-files="">
        <FileRows files={files} diff={diff} />
      </div>
    </div>
  );
}
