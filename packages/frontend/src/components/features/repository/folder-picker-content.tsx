import type { DirectoryListing } from "@openducktor/contracts";
import { ChevronUp, File, Folder, GitBranch, Home, LoaderCircle, Search } from "lucide-react";
import { type ReactElement, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { DIRECTORY_LOADING_DELAY_MS } from "./constants";
import type { FolderPickerController } from "./use-folder-picker-controller";

type FolderPickerTreeHeight = "fill" | "fixed";

function FolderPickerDirectoryBrowser({
  requestedPath,
  listing,
  filteredEntries,
  filterText,
  selectedFilePath,
  treeHeight,
  status,
  onFilterTextChange,
  onLoadDirectory,
  onGoHome,
  onSelectFile,
}: {
  requestedPath: string | undefined;
  listing: DirectoryListing | null;
  filteredEntries: DirectoryListing["entries"];
  filterText: string;
  selectedFilePath: string | null;
  treeHeight: FolderPickerTreeHeight;
  status: {
    isSubmitting: boolean;
    isInitialLoad: boolean;
    isRefreshing: boolean;
  };
  onFilterTextChange: (value: string) => void;
  onLoadDirectory: (path: string) => void;
  onGoHome: (() => void) | undefined;
  onSelectFile: (path: string) => void;
}): ReactElement {
  const { isSubmitting, isInitialLoad, isRefreshing } = status;
  const parentPath = listing?.parentPath ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm">
      <div className="border-b border-border p-3">
        <Label htmlFor="folder-picker-filter" className="sr-only">
          Filter directories
        </Label>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="folder-picker-filter"
            value={filterText}
            placeholder="Search this folder"
            className="pl-9"
            disabled={isSubmitting}
            onChange={(event) => onFilterTextChange(event.currentTarget.value)}
          />
        </div>
      </div>

      <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Go to parent folder"
          aria-disabled={isSubmitting || !parentPath}
          title="Parent"
          disabled={isSubmitting}
          className="aria-disabled:opacity-50"
          onClick={parentPath ? () => onLoadDirectory(parentPath) : undefined}
        >
          <ChevronUp className="size-4" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Go to home folder"
          aria-disabled={isSubmitting || !onGoHome}
          title="Home"
          disabled={isSubmitting}
          className="aria-disabled:opacity-50"
          onClick={onGoHome}
        >
          <Home className="size-4" />
        </Button>

        <div className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-md border border-input bg-muted/40 px-3 py-2">
          <span className="min-w-0 truncate font-mono text-sm text-foreground">
            {listing?.currentPath ?? requestedPath ?? "Loading…"}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            {isRefreshing ? (
              <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" />
                Loading…
              </span>
            ) : null}
            {listing?.currentPathIsGitRepo ? (
              <Badge variant="success" className="gap-1 whitespace-nowrap">
                <GitBranch className="size-3" />
                Git repo
              </Badge>
            ) : null}
            {listing ? (
              <p className="text-xs whitespace-nowrap text-muted-foreground">
                {filteredEntries.length} visible
              </p>
            ) : null}
          </div>
        </div>
      </div>

      <div
        data-slot="folder-picker-directory-tree"
        className={cn("relative", treeHeight === "fill" ? "min-h-0 flex-1" : "h-80")}
        aria-busy={isInitialLoad}
      >
        <div data-slot="folder-picker-directory-scroll" className="absolute inset-0">
          <ScrollArea className="size-full">
            <div className="p-1">
              {!isInitialLoad && listing && filteredEntries.length === 0 ? (
                <div className="px-3 py-6 text-sm text-muted-foreground">
                  No entries match this view.
                </div>
              ) : null}

              {filteredEntries.map((entry) => (
                <Button
                  key={entry.path}
                  type="button"
                  variant="ghost"
                  className={cn(
                    "h-9 w-full justify-between gap-3 rounded-md px-3 text-left",
                    !entry.isDirectory && selectedFilePath === entry.path && "bg-accent",
                  )}
                  disabled={isSubmitting}
                  aria-pressed={entry.isDirectory ? undefined : selectedFilePath === entry.path}
                  data-selected={entry.isDirectory ? undefined : selectedFilePath === entry.path}
                  onClick={() =>
                    entry.isDirectory ? onLoadDirectory(entry.path) : onSelectFile(entry.path)
                  }
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    {entry.isDirectory ? (
                      <Folder className="size-4 shrink-0 text-primary-emphasis" />
                    ) : (
                      <File className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    <span className="min-w-0 truncate text-sm text-foreground">{entry.name}</span>
                  </span>
                  {entry.isGitRepo ? (
                    <Badge variant="success" className="shrink-0 gap-1 whitespace-nowrap">
                      <GitBranch className="size-3" />
                      Git repo
                    </Badge>
                  ) : null}
                </Button>
              ))}
            </div>
          </ScrollArea>
        </div>

        {isInitialLoad ? (
          <div data-slot="folder-picker-directory-loading" className="absolute inset-0 bg-card p-1">
            <DelayedDirectoryLoading key={requestedPath} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function FolderPickerContent({
  controller,
  treeHeight,
}: {
  controller: FolderPickerController;
  treeHeight: FolderPickerTreeHeight;
}): ReactElement {
  const {
    requestedPath,
    manualPath,
    filterText,
    listing,
    selectedFilePath,
    filteredEntries,
    activeError,
    helperMessage,
    isInitialLoad,
    isRefreshing,
    isSubmitting,
    loadManualPath,
    loadDirectory,
    changeManualPath,
    changeFilterText,
    selectFile,
  } = controller;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <form className="grid gap-2" action={loadManualPath}>
        <Label htmlFor="folder-picker-manual-path" className="sr-only">
          Open path
        </Label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="folder-picker-manual-path"
            value={manualPath}
            placeholder="Full folder path"
            className="font-mono"
            disabled={isSubmitting}
            onChange={(event) => changeManualPath(event.currentTarget.value)}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={isSubmitting || manualPath.trim().length === 0}
          >
            Load path
          </Button>
        </div>
      </form>

      <FolderPickerDirectoryBrowser
        requestedPath={requestedPath}
        listing={listing}
        filteredEntries={filteredEntries}
        filterText={filterText}
        selectedFilePath={selectedFilePath}
        treeHeight={treeHeight}
        status={{ isSubmitting, isInitialLoad, isRefreshing }}
        onFilterTextChange={changeFilterText}
        onLoadDirectory={loadDirectory}
        onGoHome={controller.goHome}
        onSelectFile={selectFile}
      />

      <div
        data-slot="folder-picker-feedback"
        className="grid min-h-[2.625rem] gap-4"
        aria-live="polite"
      >
        {helperMessage ? (
          <div className="rounded-md border border-warning-border bg-warning-surface px-3 py-2.5 text-sm text-warning-surface-foreground">
            {helperMessage}
          </div>
        ) : null}

        {activeError ? (
          <div
            className="rounded-md border border-destructive-border bg-destructive-surface px-3 py-2 text-sm wrap-anywhere text-destructive-muted"
            role="alert"
          >
            {activeError}
          </div>
        ) : null}
      </div>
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
      <LoaderCircle className="size-4 animate-spin" />
      Loading directories…
    </div>
  );
}
