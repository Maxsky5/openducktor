import {
  ArrowRight,
  ArrowUp,
  Eye,
  EyeOff,
  File,
  Folder,
  GitBranch,
  Home,
  Search,
} from "lucide-react";
import { type ReactElement, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { DIRECTORY_LOADING_DELAY_MS } from "./constants";
import type { FolderPickerController } from "./use-folder-picker-controller";

function GitRepoBadge(): ReactElement {
  return (
    <Badge variant="success" className="shrink-0 gap-1 whitespace-nowrap" title="Git repo">
      <GitBranch className="size-3" />
      <span className="sr-only @2xs:not-sr-only">Git repo</span>
    </Badge>
  );
}

function FolderLocation({ controller }: { controller: FolderPickerController }): ReactElement {
  const { listing, isSubmitting, manualPath, goHome, loadDirectory } = controller;
  const parentPath = listing?.parentPath;
  return (
    <form className="flex min-w-0 items-center gap-1" action={controller.loadManualPath}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Go to home folder"
        aria-disabled={isSubmitting || !goHome}
        title="Home"
        disabled={isSubmitting}
        className="text-muted-foreground aria-disabled:opacity-50"
        onClick={goHome}
      >
        <Home />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Go to parent folder"
        aria-disabled={isSubmitting || !parentPath}
        title="Parent folder"
        disabled={isSubmitting}
        className="text-muted-foreground aria-disabled:opacity-50"
        onClick={parentPath ? () => loadDirectory(parentPath) : undefined}
      >
        <ArrowUp />
      </Button>
      <div className="ml-1 flex min-w-0 flex-1 items-center rounded-md border border-field-border bg-card pr-1 focus-within:border-ring">
        <div className="relative min-w-0 flex-1 font-mono text-xs">
          <Input
            embedded
            aria-label="Open path"
            autoComplete="off"
            spellCheck={false}
            value={manualPath}
            title={manualPath}
            placeholder="Full folder path"
            className="peer h-8 text-xs text-transparent focus:text-foreground"
            disabled={isSubmitting}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => controller.changeManualPath(event.currentTarget.value)}
          />
          <span
            aria-hidden
            dir="rtl"
            className="pointer-events-none absolute inset-x-3 top-1/2 -translate-y-1/2 truncate text-left peer-focus:hidden"
          >
            <bdi dir="ltr">{manualPath}</bdi>
          </span>
        </div>
        <Button
          type="submit"
          variant="ghost"
          size="icon"
          className="size-7 text-muted-foreground"
          aria-label="Load path"
          title="Load path"
          disabled={isSubmitting || !manualPath.trim()}
        >
          {controller.isRefreshing ? <Spinner className="size-4" /> : <ArrowRight />}
        </Button>
      </div>
    </form>
  );
}

export function FolderPickerContent({
  controller,
  treeHeight,
}: {
  controller: FolderPickerController;
  treeHeight: "fill" | "fixed";
}): ReactElement {
  const {
    requestedPath,
    listing,
    filteredEntries,
    filterText,
    showHidden,
    selectedFilePath,
    isSubmitting,
    isInitialLoad,
    activeError,
    helperMessage,
  } = controller;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <FolderLocation controller={controller} />
      <div className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border">
        <div className="flex items-center gap-2 border-b border-border px-3 focus-within:border-ring">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <Input
            embedded
            aria-label="Filter directories"
            value={filterText}
            placeholder="Filter by name"
            className="min-w-0 flex-1 px-0"
            disabled={isSubmitting}
            onChange={(event) => controller.changeFilterText(event.currentTarget.value)}
          />
          {helperMessage ? (
            <span className="sr-only text-xs text-muted-foreground @sm:not-sr-only">
              {helperMessage}
            </span>
          ) : null}
          {listing?.currentPathIsGitRepo && listing.currentPath === controller.manualPath ? (
            <GitRepoBadge />
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="-mr-2 size-7 text-muted-foreground aria-pressed:bg-selected-surface aria-pressed:text-foreground"
            aria-label="Show hidden files and folders"
            aria-pressed={showHidden}
            title={showHidden ? "Hide hidden files and folders" : "Show hidden files and folders"}
            disabled={isSubmitting}
            onClick={controller.toggleHidden}
          >
            {showHidden ? <Eye /> : <EyeOff />}
          </Button>
        </div>
        <div
          data-slot="folder-picker-directory-tree"
          className={cn(
            "relative",
            treeHeight === "fill" ? "min-h-0 flex-1" : "h-[clamp(9rem,28dvh,18rem)]",
          )}
          aria-busy={isInitialLoad}
        >
          <div data-slot="folder-picker-directory-scroll" className="absolute inset-0">
            <ScrollArea className="size-full">
              <div className="p-1">
                {listing && filteredEntries.length === 0 ? (
                  <div className="px-3 py-6 text-sm text-muted-foreground">
                    {filterText.trim()
                      ? "No matching entries."
                      : listing.entries.length
                        ? "This folder only contains hidden items."
                        : "No entries to show."}
                  </div>
                ) : null}

                {filteredEntries.map((entry) => (
                  <Button
                    key={entry.path}
                    type="button"
                    variant="ghost"
                    className={cn(
                      "h-9 w-full justify-between gap-3 rounded-md px-3 text-left",
                      !entry.isDirectory &&
                        selectedFilePath === entry.path &&
                        "bg-selected-surface",
                    )}
                    disabled={isSubmitting}
                    aria-pressed={entry.isDirectory ? undefined : selectedFilePath === entry.path}
                    data-selected={entry.isDirectory ? undefined : selectedFilePath === entry.path}
                    onClick={() =>
                      entry.isDirectory
                        ? controller.loadDirectory(entry.path)
                        : controller.selectFile(entry.path)
                    }
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      {entry.isDirectory ? (
                        <Folder className="size-4 shrink-0 text-primary-emphasis" />
                      ) : (
                        <File className="size-4 shrink-0 text-muted-foreground" />
                      )}
                      <span title={entry.name} className="min-w-0 truncate text-sm text-foreground">
                        {entry.name}
                      </span>
                    </span>
                    {entry.isGitRepo ? <GitRepoBadge /> : null}
                  </Button>
                ))}
              </div>
            </ScrollArea>
          </div>

          {isInitialLoad ? (
            <div
              data-slot="folder-picker-directory-loading"
              className="absolute inset-0 bg-card p-1"
            >
              <DelayedDirectoryLoading key={requestedPath} />
            </div>
          ) : null}
        </div>
      </div>
      {activeError ? (
        <p className="text-sm wrap-anywhere text-destructive" role="alert">
          {activeError}
        </p>
      ) : null}
    </div>
  );
}

function DelayedDirectoryLoading(): ReactElement | null {
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => setIsVisible(true), DIRECTORY_LOADING_DELAY_MS);
    return () => globalThis.clearTimeout(timer);
  }, []);

  if (!isVisible) {
    return null;
  }

  return (
    <div
      className="flex items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground"
      role="status"
    >
      <Spinner className="size-4" />
      Loading directories…
    </div>
  );
}
