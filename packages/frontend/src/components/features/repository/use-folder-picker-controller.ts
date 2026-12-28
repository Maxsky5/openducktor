import type { DirectoryListing } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useReducer } from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { directoryListingQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";

export type FolderPickerCommonProps = {
  runnerId?: string | null | undefined;
  title: string;
  description: string;
  confirmLabel: string;
  initialPath?: string | undefined;
  requireGitRepo?: boolean;
  selectionMode?: "directory" | "file";
  onConfirm: (path: string) => Promise<void> | void;
};

type FolderPickerState = {
  requestedPath: string | undefined;
  manualPath: string;
  filterText: string;
  selectedFilePath: string | null;
  submitError: string | null;
  isSubmitting: boolean;
};

type FolderPickerAction =
  | { type: "manualPathChanged"; value: string }
  | { type: "filterTextChanged"; value: string }
  | { type: "directoryRequested"; path: string | undefined }
  | { type: "fileSelected"; path: string }
  | { type: "fileSelectionCleared" }
  | { type: "submitStarted" }
  | { type: "submitFailed"; error: string }
  | { type: "submitFinished" };

export type FolderPickerController = {
  requestedPath: string | undefined;
  manualPath: string;
  filterText: string;
  listing: DirectoryListing | null;
  selectedFilePath: string | null;
  filteredEntries: DirectoryListing["entries"];
  activeError: string | null;
  helperMessage: string | null;
  isSubmitting: boolean;
  isInitialLoad: boolean;
  isRefreshing: boolean;
  isCurrentPathSelectable: boolean;
  canDismiss: boolean;
  loadManualPath: () => void;
  loadDirectory: (path: string) => void;
  goHome: (() => void) | undefined;
  confirm: () => Promise<void>;
  close: () => void;
  changeManualPath: (value: string) => void;
  changeFilterText: (value: string) => void;
  selectFile: (path: string) => void;
};

function usePickerDirectory(
  requestedRunnerId: string | null | undefined,
  requestedPath: string | undefined,
  open: boolean,
  includeFiles: boolean,
  dispatch: (action: FolderPickerAction) => void,
) {
  const target = useRunnerSelection(undefined, null, requestedRunnerId);
  const runnerId = target.ready ? target.runnerId : null;
  const query = useQuery({
    ...directoryListingQueryOptions(runnerId, requestedPath, includeFiles),
    enabled: open && !!runnerId,
  });
  const listing = query.data ?? null;
  const loadDirectory = (path: string | undefined) => {
    if (!runnerId) return;
    if (path === requestedPath) void query.refetch();
    else dispatch({ type: "directoryRequested", path });
  };
  // An omitted path asks the selected runner for its home folder.
  const canGoHome = listing?.homePath || (requestedPath && query.isError);
  return {
    listing,
    readyListing: query.isSuccess && !query.isFetching ? listing : null,
    isInitialLoad: target.isPending || (!!runnerId && query.isPending),
    isRefreshing: query.isFetching && !!listing,
    loadError: target.reason ?? (query.error ? errorMessage(query.error) : null),
    loadDirectory,
    goHome: canGoHome ? () => loadDirectory(listing?.homePath ?? undefined) : undefined,
  };
}

export function useFolderPickerController({
  runnerId: requestedRunnerId,
  open,
  onOpenChange,
  initialPath,
  requireGitRepo,
  selectionMode,
  onConfirm,
}: {
  runnerId?: string | null | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialPath: string | undefined;
  requireGitRepo: boolean;
  selectionMode: "directory" | "file";
  onConfirm: (path: string) => Promise<void> | void;
}): FolderPickerController {
  const [state, dispatch] = useReducer(folderPickerReducer, initialPath, initialFolderPickerState);
  const { requestedPath, manualPath, filterText, selectedFilePath, submitError, isSubmitting } =
    state;

  const { listing, readyListing, isInitialLoad, isRefreshing, loadError, loadDirectory, goHome } =
    usePickerDirectory(requestedRunnerId, requestedPath, open, selectionMode === "file", dispatch);
  const listedFilePath = hasFile(listing, selectedFilePath) ? selectedFilePath : null;

  useEffect(() => {
    if (!selectedFilePath || !listing || listedFilePath) {
      return;
    }

    dispatch({ type: "fileSelectionCleared" });
  }, [listedFilePath, listing, selectedFilePath]);

  const confirmPath = getConfirmPath({
    filePath: listedFilePath,
    listing: readyListing,
    requireGitRepo,
    selectionMode,
  });

  const filteredEntries = useMemo(() => filterEntries(listing, filterText), [listing, filterText]);

  const loadManualPath = (): void => {
    const nextPath = manualPath.trim();
    if (!nextPath) {
      return;
    }

    loadDirectory(nextPath);
  };

  const confirm = async (): Promise<void> => {
    if (!confirmPath) {
      return;
    }

    dispatch({ type: "submitStarted" });
    try {
      await onConfirm(confirmPath);
      onOpenChange(false);
    } catch (error: unknown) {
      dispatch({ type: "submitFailed", error: errorMessage(error) });
    } finally {
      dispatch({ type: "submitFinished" });
    }
  };

  const activeError = submitError ?? loadError;
  const helperMessage = getRepoHint(listing, requireGitRepo);

  return {
    requestedPath,
    manualPath,
    filterText,
    listing,
    selectedFilePath: listedFilePath,
    filteredEntries,
    activeError,
    helperMessage,
    isSubmitting,
    isInitialLoad,
    isRefreshing,
    isCurrentPathSelectable: confirmPath !== null,
    canDismiss: !isSubmitting,
    loadManualPath,
    loadDirectory,
    goHome,
    confirm,
    close: () => onOpenChange(false),
    changeManualPath: (value) => dispatch({ type: "manualPathChanged", value }),
    changeFilterText: (value) => dispatch({ type: "filterTextChanged", value }),
    selectFile: (path) => dispatch({ type: "fileSelected", path }),
  };
}

const initialFolderPickerState = (initialPath: string | undefined): FolderPickerState => ({
  requestedPath: initialPath,
  manualPath: "",
  filterText: "",
  selectedFilePath: null,
  submitError: null,
  isSubmitting: false,
});

const folderPickerReducer = (
  state: FolderPickerState,
  action: FolderPickerAction,
): FolderPickerState => {
  switch (action.type) {
    case "manualPathChanged":
      return { ...state, manualPath: action.value };
    case "filterTextChanged":
      return { ...state, filterText: action.value };
    case "directoryRequested":
      return {
        ...state,
        requestedPath: action.path,
        filterText: "",
        selectedFilePath: null,
        submitError: null,
      };
    case "fileSelected":
      return { ...state, selectedFilePath: action.path, submitError: null };
    case "fileSelectionCleared":
      return { ...state, selectedFilePath: null };
    case "submitStarted":
      return { ...state, submitError: null, isSubmitting: true };
    case "submitFailed":
      return { ...state, submitError: action.error };
    case "submitFinished":
      return { ...state, isSubmitting: false };
  }
};

const hasFile = (listing: DirectoryListing | null, filePath: string | null): boolean => {
  if (!listing || !filePath) {
    return false;
  }

  return listing.entries.some((entry) => !entry.isDirectory && entry.path === filePath);
};

const filterEntries = (
  listing: DirectoryListing | null,
  filterText: string,
): DirectoryListing["entries"] => {
  if (!listing) {
    return [];
  }

  const filter = filterText.trim().toLocaleLowerCase();
  if (!filter) {
    return listing.entries;
  }

  return listing.entries.filter((entry) => {
    return (
      entry.name.toLocaleLowerCase().includes(filter) ||
      entry.path.toLocaleLowerCase().includes(filter)
    );
  });
};

const getConfirmPath = ({
  filePath,
  listing,
  requireGitRepo,
  selectionMode,
}: {
  filePath: string | null;
  listing: DirectoryListing | null;
  requireGitRepo: boolean;
  selectionMode: "directory" | "file";
}): string | null => {
  if (!listing) {
    return null;
  }
  if (selectionMode === "file") {
    return filePath;
  }
  if (requireGitRepo && !listing.currentPathIsGitRepo) {
    return null;
  }
  return listing.currentPath;
};

const getRepoHint = (listing: DirectoryListing | null, requireGitRepo: boolean): string | null => {
  if (!requireGitRepo || !listing || listing.currentPathIsGitRepo) {
    return null;
  }

  return "Only Git repositories can be opened. Navigate into a repository before continuing.";
};
