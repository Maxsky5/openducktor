import type { ChatLinkedFile } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { workspaceFileTreeQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import { useQuery } from "@tanstack/react-query";
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { FileTypeIcon } from "@/components/ui/file-type-icon";
import { ToolbarSearchField } from "@/components/ui/search-field";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { buildFilePathIndex, type FilePathMatch, searchFilePaths } from "./file-path-search";
import type { SessionFileContext } from "./session-file-tabs-context";

type FileSearchProps = {
  context: SessionFileContext;
  /** The launcher shows, so the search can read the files. */
  isActive: boolean;
  /** Grows when the field must take keyboard focus. Zero asks for no focus. */
  focusRequest: number;
  onFocusDone: () => void;
  onPickFile: (file: ChatLinkedFile) => void;
  /** What the launcher shows while the field is empty. */
  children: ReactNode;
};

/** A file search above the tab kind cards of a New tab. The results replace the cards. */
export function FileSearch({
  context,
  isActive,
  focusRequest,
  onFocusDone,
  onPickFile,
  children,
}: FileSearchProps): ReactElement {
  const fieldId = useId();
  const listId = useId();
  const input = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const hasQuery = query.trim() !== "";
  const results = useFileSearchResults(context, isActive, query);
  const matches = results.kind === "matches" ? results.matches : [];
  const active = Math.min(activeIndex, Math.max(matches.length - 1, 0));

  useEffect(() => {
    if (focusRequest === 0 || !isActive) return;
    input.current?.focus();
    onFocusDone();
  }, [focusRequest, isActive, onFocusDone]);

  const pick = (match: FilePathMatch | undefined): void => {
    if (!match || results.kind !== "matches") return;
    onPickFile({ rootPath: results.rootPath, relativePath: match.path });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // Enter and the arrow keys of an input method pick its text, not a file.
    if (matches.length === 0 || event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((active + step + matches.length) % matches.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      pick(matches[active]);
    }
  };
  const optionId = (index: number): string => `${listId}-${index}`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-4 pt-4">
        <ToolbarSearchField
          ref={input}
          id={fieldId}
          label="Search files"
          placeholder="Search files"
          size="md"
          value={query}
          listAttributes={{
            role: "combobox",
            "aria-controls": listId,
            "aria-expanded": matches.length > 0,
            "aria-autocomplete": "list",
            "aria-activedescendant": matches.length > 0 ? optionId(active) : undefined,
          }}
          onKeyDown={onKeyDown}
          onValueChange={(value) => {
            setQuery(value);
            setActiveIndex(0);
          }}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {hasQuery ? (
          <FileSearchBody
            results={results}
            query={query.trim()}
            listId={listId}
            active={active}
            optionId={optionId}
            onActive={setActiveIndex}
            onPick={pick}
          />
        ) : (
          children
        )}
      </div>
    </div>
  );
}

type FileSearchResults =
  | { kind: "message"; message: string; role: "status" | "alert" }
  | {
      kind: "matches";
      matches: FilePathMatch[];
      /** The root of the tree that the host read. A symlink makes it differ from the requested path. */
      rootPath: string;
    };

const useFileSearchResults = (
  context: SessionFileContext,
  isActive: boolean,
  query: string,
): FileSearchResults => {
  const { rootPath, targetBranch, branchKey, workspaceSession, unavailableReason } = context;
  const tree = useQuery({
    ...workspaceFileTreeQueryOptions(
      rootPath ?? "__inactive_file_tree__",
      targetBranch,
      branchKey,
      workspaceSession ? { kind: "chat", session: workspaceSession } : undefined,
    ),
    enabled: isActive && rootPath !== null && unavailableReason === null,
  });
  const entries = tree.data?.entries;
  const index = useMemo(() => buildFilePathIndex(entries), [entries]);
  // The search takes a few milliseconds, so the list always matches the text of the field and
  // Enter never opens a result of an earlier query.
  const matches = useMemo(() => searchFilePaths(index, query), [index, query]);
  const { isError, error } = tree;
  const treeRootPath = tree.data?.rootPath;
  // The list scrolls its active row into view when the results change, so they keep their
  // identity while nothing changes.
  return useMemo((): FileSearchResults => {
    if (unavailableReason) return { kind: "message", message: unavailableReason, role: "status" };
    if (rootPath === null) {
      return { kind: "message", message: "No repository is selected.", role: "status" };
    }
    if (isError) return { kind: "message", message: errorMessage(error), role: "alert" };
    if (treeRootPath === undefined) {
      return { kind: "message", message: "Loading files…", role: "status" };
    }
    return { kind: "matches", matches, rootPath: treeRootPath };
  }, [error, isError, matches, rootPath, treeRootPath, unavailableReason]);
};

function FileSearchBody({
  results,
  query,
  listId,
  active,
  optionId,
  onActive,
  onPick,
}: {
  results: FileSearchResults;
  query: string;
  listId: string;
  active: number;
  optionId: (index: number) => string;
  onActive: (index: number) => void;
  onPick: (match: FilePathMatch) => void;
}): ReactElement {
  const list = useRef<HTMLUListElement | null>(null);
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [active, results]);
  if (results.kind === "message") {
    return (
      <p
        role={results.role}
        className={cn(
          "px-4 py-6 text-center text-sm",
          results.role === "alert" ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {results.message}
      </p>
    );
  }
  if (results.matches.length === 0) {
    return (
      <p role="status" className="px-4 py-6 text-center text-sm text-muted-foreground">
        No files match <span className="font-medium text-foreground">“{query}”</span>
      </p>
    );
  }
  return (
    <ul
      ref={list}
      id={listId}
      role="listbox"
      aria-label="Files"
      className="@container/file-search flex flex-col gap-px px-2 py-2"
    >
      {results.matches.map((match, index) => (
        <li
          key={match.path}
          id={optionId(index)}
          role="option"
          aria-selected={index === active}
          className={cn(
            "flex min-h-8 cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm",
            index === active ? "bg-selected-surface" : "hover:bg-muted",
          )}
          onMouseMove={() => {
            if (index !== active) onActive(index);
          }}
          // Keep focus in the field, so the keys keep working after a click.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(match)}
        >
          <FileTypeIcon filePath={match.path} className="mt-0.5 size-4 shrink-0" />
          <FileMatchLabel match={match} />
          {index === active ? (
            // Shows that Enter opens the highlighted file.
            <Kbd aria-hidden="true" className="shrink-0">
              ↵
            </Kbd>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function FileMatchLabel({ match }: { match: FilePathMatch }): ReactElement {
  const { path, nameStart, positions } = match;
  const marked = new Set(positions);
  const folder = nameStart > 0;
  // A narrow list puts the folder under the file name, so both stay readable.
  return (
    <span className="flex min-w-0 flex-1 flex-col @md/file-search:flex-row @md/file-search:items-baseline @md/file-search:gap-2">
      <span className="min-w-0 truncate text-foreground @md/file-search:max-w-[70%] @md/file-search:shrink-0">
        <MarkedText text={path} start={nameStart} end={path.length} marked={marked} />
      </span>
      {folder ? (
        <span className="min-w-0 truncate text-left text-xs text-muted-foreground" dir="rtl">
          <bdi>
            <MarkedText text={path} start={0} end={nameStart - 1} marked={marked} />
          </bdi>
        </span>
      ) : null}
    </span>
  );
}

/** The part of `text` from `start` to `end`, with each matched character marked. */
function MarkedText({
  text,
  start,
  end,
  marked,
}: {
  text: string;
  start: number;
  end: number;
  marked: ReadonlySet<number>;
}): ReactElement {
  const parts: ReactNode[] = [];
  let runStart = start;
  for (let index = start; index <= end; index += 1) {
    const isBoundary = index === end || marked.has(index) !== marked.has(runStart);
    if (!isBoundary) continue;
    if (index > runStart) {
      const part = text.slice(runStart, index);
      parts.push(
        marked.has(runStart) ? (
          <mark key={runStart} className="rounded-sm bg-text-highlight text-inherit">
            {part}
          </mark>
        ) : (
          part
        ),
      );
    }
    runStart = index;
  }
  return <>{parts}</>;
}
