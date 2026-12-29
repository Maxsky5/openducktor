import type { DirectoryListing } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useReducer } from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { directoryListingQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";

export type FolderPickerControllerOptions = {
  runnerId?: string | null | undefined;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  initialPath?: string | undefined;
  requireGitRepo?: boolean;
  selectionMode?: "directory" | "file";
  onConfirm: (path: string) => Promise<void> | void;
};

type FolderPickerState = {
  requestedPath: string | undefined;
  manualPath: string | null;
  filterText: string;
  showHidden: boolean;
  selectedFilePath: string | null;
  submitError: string | null;
  isSubmitting: boolean;
};

type FolderPickerAction =
  | { type: "manualPathChanged"; value: string | null }
  | { type: "filterTextChanged"; value: string }
  | { type: "toggleHidden" }
  | { type: "directoryRequested"; path: string | undefined }
  | { type: "fileSelected"; path: string }
  | { type: "fileSelectionCleared" }
  | { type: "submitStarted" }
  | { type: "submitFailed"; error: string }
  | { type: "submitFinished" };

export type FolderPickerController = ReturnType<typeof useFolderPickerController>;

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
    if (path === requestedPath) {
      dispatch({ type: "manualPathChanged", value: null });
      void query.refetch();
    } else dispatch({ type: "directoryRequested", path });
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
  open = true,
  onOpenChange,
  initialPath,
  requireGitRepo = false,
  selectionMode = "directory",
  onConfirm,
}: FolderPickerControllerOptions) {
  const [state, dispatch] = useReducer(folderPickerReducer, initialPath, initialFolderPickerState);
  const { requestedPath, filterText, showHidden, selectedFilePath, submitError, isSubmitting } =
    state;

  const { listing, readyListing, isInitialLoad, isRefreshing, loadError, loadDirectory, goHome } =
    usePickerDirectory(requestedRunnerId, requestedPath, open, selectionMode === "file", dispatch);
  const filteredEntries = useMemo(() => {
    if (!listing) return [];
    const filter = filterText.trim().toLocaleLowerCase();
    return listing.entries.filter(
      ({ name }) =>
        (showHidden || !name.startsWith(".")) &&
        (!filter || name.toLocaleLowerCase().includes(filter)),
    );
  }, [listing, filterText, showHidden]);
  const listedFilePath =
    selectedFilePath &&
    filteredEntries.some((entry) => !entry.isDirectory && entry.path === selectedFilePath)
      ? selectedFilePath
      : null;

  useEffect(() => {
    if (!selectedFilePath || !listing || listedFilePath) {
      return;
    }

    dispatch({ type: "fileSelectionCleared" });
  }, [listedFilePath, listing, selectedFilePath]);

  const currentPath = listing?.currentPath ?? requestedPath ?? "";
  const manualPath = state.manualPath ?? currentPath;
  const confirmPath = getConfirmPath({
    filePath: listedFilePath,
    listing: manualPath === currentPath ? readyListing : null,
    requireGitRepo,
    selectionMode,
  });

  const loadManualPath = (): void => {
    const nextPath = manualPath.trim();
    if (!nextPath) {
      return;
    }

    loadDirectory(nextPath);
  };

  const confirm = async (): Promise<void> => {
    if (!confirmPath || isSubmitting) {
      return;
    }

    dispatch({ type: "submitStarted" });
    try {
      await onConfirm(confirmPath);
      onOpenChange?.(false);
    } catch (error: unknown) {
      dispatch({ type: "submitFailed", error: errorMessage(error) });
    } finally {
      dispatch({ type: "submitFinished" });
    }
  };

  const activeError = submitError ?? loadError;
  const helperMessage =
    requireGitRepo && listing && !listing.currentPathIsGitRepo ? "Choose a Git repository." : null;

  return {
    requestedPath,
    manualPath,
    filterText,
    showHidden,
    listing,
    selectedFilePath: listedFilePath,
    filteredEntries,
    activeError,
    helperMessage,
    isSubmitting,
    isInitialLoad,
    isRefreshing,
    isCurrentPathSelectable: confirmPath !== null,
    loadManualPath,
    loadDirectory,
    goHome,
    confirm,
    changeManualPath: (value: string) => dispatch({ type: "manualPathChanged", value }),
    changeFilterText: (value: string) => dispatch({ type: "filterTextChanged", value }),
    toggleHidden: () => dispatch({ type: "toggleHidden" }),
    selectFile: (path: string) => dispatch({ type: "fileSelected", path }),
  };
}

const initialFolderPickerState = (initialPath: string | undefined): FolderPickerState => ({
  requestedPath: initialPath,
  manualPath: null,
  filterText: "",
  showHidden: false,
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
      return { ...state, manualPath: action.value, submitError: null };
    case "filterTextChanged":
      return { ...state, filterText: action.value };
    case "toggleHidden":
      return { ...state, showHidden: !state.showHidden };
    case "directoryRequested":
      return {
        ...state,
        requestedPath: action.path,
        manualPath: null,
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
