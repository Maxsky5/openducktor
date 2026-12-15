import type {
  ChatFileScope,
  WorkspaceFileScope,
  WorkspaceFileTreeContext,
  WorkspaceFileTreeCursor,
  WorkspaceFileTreeEntry,
  WorkspaceFileTreeRefreshInput,
  WorkspaceFileTreeRefreshResult,
  DirectoryListing,
  FilesystemListDirectoryInput,
  WorkspaceFileTree,
  WorkspaceTextFileReadResult,
  WorkspaceTextFileReadInput,
  WorkspaceTextFileWriteInput,
  WorkspaceTextFileWriteResult,
  RunnerId,
} from "@openducktor/contracts";
import {
  imagePreviewMime,
  mediaPreviewMime,
  MEDIA_PREVIEW_CAPABILITY,
} from "@openducktor/contracts";
import { normalizePathForComparison } from "@openducktor/path-support";
import {
  mutationOptions,
  type Query,
  type QueryClient,
  type QueryKey,
  queryOptions,
} from "@tanstack/react-query";
import {
  type WorkspaceGitRefresh,
  scheduleWorkspaceRefresh,
  workspaceReadContext,
  workspaceRefreshMode,
} from "./workspace-refresh";
import { connectionHost, connectionOf } from "../connection/client-connection";
import { runImagePreview } from "../lib/image-preview-queue";
import { recordCachedImageBytes } from "./image-cache-budget";
import { SKIPPED_QUERY_KEY_SEGMENT, skippedQueryOptions } from "./skipped-query";

const DIRECTORY_LISTING_STALE_TIME_MS = 1_000;
const DEFAULT_PATH_QUERY_KEY = "__default__";
const NO_TARGET_BRANCH_QUERY_KEY = "__no_target_branch__";

export const filesystemQueryKeys = {
  all: ["filesystem"] as const,
  resolvedPath: (runnerId: RunnerId, path: string) =>
    [...filesystemQueryKeys.all, "resolved-path", runnerId, path] as const,
  directory: (runnerId: RunnerId, path?: string, includeFiles = false) =>
    [
      ...filesystemQueryKeys.all,
      "directory",
      runnerId,
      path ?? DEFAULT_PATH_QUERY_KEY,
      includeFiles,
    ] as const,
  /** The key of a read without a runner or a folder. It matches no live read. */
  skipped: (kind: "directory" | "tree") =>
    [...filesystemQueryKeys.all, kind, SKIPPED_QUERY_KEY_SEGMENT] as const,
  treeRoot: (runnerId: RunnerId, rootPath: string) =>
    [...filesystemQueryKeys.all, "tree", runnerId, rootPath] as const,
  tree: (
    runnerId: RunnerId,
    rootPath: string,
    targetBranch?: string | null,
    branchKey?: string,
    scope?: ChatFileScope,
  ) =>
    [
      ...filesystemQueryKeys.treeRoot(runnerId, rootPath),
      targetBranch ?? NO_TARGET_BRANCH_QUERY_KEY,
      ...(branchKey === undefined ? [] : [branchKey]),
      ...scopeKeyPart(scope),
    ] as const,
  textFileRoot: (runnerId: RunnerId, rootPath: string) =>
    [...filesystemQueryKeys.all, "text-file", runnerId, rootPath] as const,
  textFile: (
    runnerId: RunnerId,
    rootPath: string,
    relativePath: string,
    scope?: WorkspaceFileScope,
  ) =>
    [
      ...filesystemQueryKeys.textFileRoot(runnerId, rootPath),
      relativePath,
      ...scopeKeyPart(scope),
    ] as const,
  image: (runnerId: RunnerId, rootPath: string, relativePath: string, scope?: WorkspaceFileScope) =>
    [
      ...filesystemQueryKeys.textFile(runnerId, rootPath, relativePath, scope),
      "image-preview",
    ] as const,
};

/** A scoped read keeps its own entry, after the directory segments that refreshes invalidate. */
function scopeKeyPart<Scope>(scope: Scope | undefined) {
  return scope ? [scope] : [];
}

export const resolvedPathQueryOptions = (runnerId: RunnerId, path: string) =>
  queryOptions({
    queryKey: filesystemQueryKeys.resolvedPath(runnerId, path),
    queryFn: ({ client }) => connectionHost(client).filesystemResolvePath(runnerId, path),
    staleTime: 0,
    retry: false,
  });

const isImagePreviewQuery = (queryKey: QueryKey): boolean =>
  queryKey[queryKey.length - 1] === "image-preview";

const isPathWithinRoot = (candidate: string, root: string): boolean => {
  const normalizedCandidate = normalizePathForComparison(candidate);
  const normalizedRoot = normalizePathForComparison(root).replace(/\/+$/, "");
  return (
    normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}/`)
  );
};

const invalidateChangedImageQueries = (
  queryClient: QueryClient,
  runnerId: RunnerId,
  rootPath: string,
  changedRelativePaths: readonly string[],
): void => {
  if (changedRelativePaths.length === 0) return;
  const normalizedRoot = normalizePathForComparison(rootPath).replace(/\/+$/, "");
  const relativeSet = new Set(changedRelativePaths);
  const absoluteSet = new Set(
    changedRelativePaths.map((relativePath) =>
      normalizePathForComparison(`${normalizedRoot}/${relativePath.replace(/^\/+/, "")}`),
    ),
  );
  void queryClient.invalidateQueries({
    queryKey: filesystemQueryKeys.textFileRoot(runnerId, rootPath),
    predicate: (query) => {
      if (!isImagePreviewQuery(query.queryKey)) return false;
      const relativeSegment = query.queryKey[4];
      return relativeSegment !== undefined && relativeSet.has(String(relativeSegment));
    },
  });
  void queryClient.invalidateQueries({
    queryKey: ["local-image", runnerId],
    predicate: (query) => {
      const pathSegment = query.queryKey[2];
      return (
        pathSegment !== undefined &&
        absoluteSet.has(normalizePathForComparison(String(pathSegment)))
      );
    },
  });
};

export const refreshWorkspaceFileQueries = (
  queryClient: QueryClient,
  runnerId: RunnerId,
  rootPath: string,
  mode: "full" | "incremental" = "incremental",
  refreshGit?: WorkspaceGitRefresh,
): Promise<void> => {
  if (mode === "full") {
    // Stop old reads now, even while the previous refresh waits for Git.
    void queryClient.cancelQueries({ queryKey: filesystemQueryKeys.treeRoot(runnerId, rootPath) });
    void queryClient.cancelQueries({
      queryKey: filesystemQueryKeys.textFileRoot(runnerId, rootPath),
    });
  }
  return scheduleWorkspaceRefresh(
    queryClient,
    runnerId,
    rootPath,
    mode,
    async () => {
      const treeKey = filesystemQueryKeys.treeRoot(runnerId, rootPath);
      const textKey = filesystemQueryKeys.textFileRoot(runnerId, rootPath);
      const isFull = workspaceRefreshMode(queryClient, runnerId, rootPath) === "full";
      const textFilter = isFull
        ? { queryKey: textKey }
        : { queryKey: textKey, predicate: (query: Query) => !isImagePreviewQuery(query.queryKey) };
      await Promise.all([
        queryClient.cancelQueries({ queryKey: treeKey }),
        queryClient.cancelQueries(textFilter),
      ]);
      if (isFull) {
        // Inactive trees cannot read during this refresh. Drop their cursors for the next read.
        queryClient.removeQueries({ queryKey: treeKey, type: "inactive" });
      }
      const invalidations: Promise<void>[] = [
        queryClient.invalidateQueries({ queryKey: treeKey }, { throwOnError: true }),
        queryClient.invalidateQueries(textFilter, { throwOnError: true }),
      ];
      if (isFull) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: ["local-image", runnerId],
            predicate: (query) => {
              const pathSegment = query.queryKey[2];
              return pathSegment !== undefined && isPathWithinRoot(String(pathSegment), rootPath);
            },
          }),
        );
      }
      await Promise.all(invalidations);
    },
    refreshGit,
  );
};

export const invalidateWorkspaceFileQueries = (
  queryClient: QueryClient,
  runnerId: RunnerId,
  rootPath: string,
): Promise<void> => refreshWorkspaceFileQueries(queryClient, runnerId, rootPath, "full");

export type WorkspaceFileTreeView = WorkspaceFileTree & {
  cursor?: WorkspaceFileTreeCursor;
  context?: WorkspaceFileTreeContext;
};
type RefreshFields = Pick<
  WorkspaceFileTreeRefreshInput,
  "runnerId" | "rootPath" | "refreshId" | "targetBranch" | "scope"
>;
/** The listing of a folder of a runner. A null runner reads nothing. */
export const directoryListingQueryOptions = (
  runnerId: RunnerId | null,
  path?: string,
  includeFiles = false,
) => {
  if (runnerId === null) {
    return skippedQueryOptions<DirectoryListing, QueryKey>({
      queryKey: filesystemQueryKeys.skipped("directory"),
      staleTime: DIRECTORY_LISTING_STALE_TIME_MS,
    });
  }
  const listDirectoryInput: FilesystemListDirectoryInput = { runnerId };
  if (path) listDirectoryInput.path = path;
  if (includeFiles) listDirectoryInput.includeFiles = true;
  // A plain key type lets a view swap these options for the skipped options.
  return queryOptions<DirectoryListing, Error, DirectoryListing, QueryKey>({
    queryKey: filesystemQueryKeys.directory(runnerId, path, includeFiles),
    queryFn: ({ client }): Promise<DirectoryListing> =>
      connectionHost(client).filesystemListDirectory(listDirectoryInput),
    staleTime: DIRECTORY_LISTING_STALE_TIME_MS,
  });
};

/** The file tree of a folder of a runner. A null runner or folder reads nothing. */
export const workspaceFileTreeQueryOptions = (
  runnerId: RunnerId | null,
  rootPath: string | null,
  targetBranch?: string | null,
  branchKey?: string,
  scope?: ChatFileScope,
) => {
  if (runnerId === null || rootPath === null) {
    return skippedQueryOptions<WorkspaceFileTreeView, QueryKey>({
      queryKey: filesystemQueryKeys.skipped("tree"),
      staleTime: 0,
    });
  }
  const queryKey = filesystemQueryKeys.tree(runnerId, rootPath, targetBranch, branchKey, scope);
  // A plain key type lets a view swap these options for the skipped options.
  return queryOptions<WorkspaceFileTreeView, Error, WorkspaceFileTreeView, QueryKey>({
    queryKey,
    queryFn: async ({ client, signal }): Promise<WorkspaceFileTreeView> => {
      const host = connectionHost(client);
      const prior = client.getQueryData<WorkspaceFileTreeView>(queryKey);
      const refreshId =
        workspaceReadContext(client, runnerId, rootPath)?.refreshId ?? crypto.randomUUID();
      const common: RefreshFields = {
        runnerId,
        rootPath,
        refreshId,
      };
      if (targetBranch) common.targetBranch = targetBranch;
      if (scope) common.scope = scope;
      const input: WorkspaceFileTreeRefreshInput =
        prior?.cursor && workspaceRefreshMode(client, runnerId, rootPath) !== "full"
          ? { ...common, mode: "incremental", base: prior.cursor }
          : { ...common, mode: "full" };
      const result = await host.filesystemRefreshTree(input);
      signal.throwIfAborted();
      if (result.kind === "patch") {
        invalidateChangedImageQueries(client, runnerId, rootPath, [
          ...result.upserts.map((entry) => entry.path),
          ...result.removals,
        ]);
      }
      let view = applyRefresh(prior, result);
      if (view === null) {
        const resetResult = await host.filesystemRefreshTree({
          ...common,
          refreshId: crypto.randomUUID(),
          mode: "full",
        });
        signal.throwIfAborted();
        view = applyRefresh(undefined, resetResult);
        if (view === null)
          throw new Error("Workspace context changed during refresh. Refresh again.");
      }
      assertSelectedBranch(view.context, branchKey);
      return view;
    },
    staleTime: 0,
    retry: false,
  });
};

export const workspaceTextFileQueryOptions = (
  runnerId: RunnerId,
  rootPath: string,
  relativePath: string,
  scope?: WorkspaceFileScope,
) =>
  queryOptions({
    queryKey: filesystemQueryKeys.textFile(runnerId, rootPath, relativePath, scope),
    ...fileReadOptions(runnerId, rootPath, relativePath, scope),
  });

export const workspaceImageFileQueryOptions = (
  runnerId: RunnerId,
  rootPath: string,
  relativePath: string,
  scope?: WorkspaceFileScope,
) => queryOptions(imageReadOptions(runnerId, rootPath, relativePath, scope));

export const workspaceFilePreviewQueryOptions = (
  runnerId: RunnerId,
  rootPath: string,
  relativePath: string,
  scope?: WorkspaceFileScope,
  options?: { mediaPreview: boolean },
) => {
  const filename = relativePath.slice(relativePath.lastIndexOf("/") + 1);
  const dot = filename.lastIndexOf(".");
  const extension = dot > 0 ? filename.slice(dot) : "";
  if (options?.mediaPreview && mediaPreviewMime(extension))
    return queryOptions<WorkspaceTextFileReadResult>({
      queryKey: [
        ...filesystemQueryKeys.textFile(runnerId, rootPath, relativePath, scope),
        "media-preview",
      ],
      ...fileReadOptions(runnerId, rootPath, relativePath, scope, true),
      gcTime: 0,
    });
  if (imagePreviewMime(extension))
    return queryOptions<WorkspaceTextFileReadResult>(
      imageReadOptions(runnerId, rootPath, relativePath, scope),
    );
  return queryOptions<WorkspaceTextFileReadResult>({
    queryKey: filesystemQueryKeys.textFile(runnerId, rootPath, relativePath, scope),
    ...fileReadOptions(runnerId, rootPath, relativePath, scope),
  });
};

export const workspaceTextFileWriteMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (input: WorkspaceTextFileWriteInput): Promise<WorkspaceTextFileWriteResult> =>
      connectionHost(queryClient).filesystemWriteTextFile(input),
    onSuccess: async (result, input) => {
      const textKey = filesystemQueryKeys.textFile(
        input.runnerId,
        result.rootPath,
        result.relativePath,
        input.scope,
      );
      await queryClient.cancelQueries({ queryKey: textKey, exact: true });
      queryClient.setQueryData(textKey, result);
      // Keep tree read errors in the explorer so a completed write still counts as saved.
      await queryClient.invalidateQueries({
        queryKey: filesystemQueryKeys.treeRoot(input.runnerId, result.rootPath),
        refetchType: "none",
      });
    },
  });

const imageReadOptions = (
  runnerId: RunnerId,
  rootPath: string,
  relativePath: string,
  scope?: WorkspaceFileScope,
) => {
  const read = fileReadOptions(runnerId, rootPath, relativePath, scope);
  const queryKey = filesystemQueryKeys.image(runnerId, rootPath, relativePath, scope);
  return {
    ...read,
    queryKey,
    queryFn: (context: { client: QueryClient; signal: AbortSignal }) =>
      runImagePreview(context.signal, async () => {
        const result = await read.queryFn(context);
        if (result.kind === "image") {
          recordCachedImageBytes(
            context.client,
            queryKey,
            result.size || Math.ceil((result.base64.length * 3) / 4),
            result,
          );
        }
        return result;
      }),
    // Full workspace refreshes and matching tree patches invalidate changed panel images, while
    // unchanged images stay cached across tab and session switches within the inactive byte budget.
    staleTime: Number.POSITIVE_INFINITY,
  };
};

const fileReadOptions = (
  runnerId: RunnerId,
  rootPath: string,
  relativePath: string,
  scope?: WorkspaceFileScope,
  mediaPreview = false,
) => ({
  queryFn: async ({
    client,
    signal,
  }: {
    client: QueryClient;
    signal: AbortSignal;
  }): Promise<WorkspaceTextFileReadResult> => {
    const input: WorkspaceTextFileReadInput = { runnerId, rootPath, relativePath };
    if (mediaPreview) {
      if (connectionOf(client).host.hasCapability?.(MEDIA_PREVIEW_CAPABILITY) === false)
        throw new Error("Update the host to preview audio and video files.");
      input.mediaPreview = true;
    }
    if (scope) input.scope = scope;
    const readContext = workspaceReadContext(client, runnerId, rootPath);
    if (readContext) input.readContext = readContext;
    const result = await connectionHost(client).filesystemReadTextFile(input);
    signal.throwIfAborted();
    return result;
  },
  retry: false,
  staleTime: DIRECTORY_LISTING_STALE_TIME_MS,
});

const assertSelectedBranch = (
  context: WorkspaceFileTreeContext | undefined,
  branchKey?: string,
) => {
  if (!branchKey || branchKey === "unknown" || branchKey === "__unknown_branch__") return;
  let matches = context?.branch === branchKey;
  if (branchKey.startsWith("branch:")) matches = context?.branch === branchKey.slice(7);
  if (branchKey.startsWith("detached:"))
    matches = context?.branch === null && context.head === branchKey.slice(9);
  if (branchKey === "detached") matches ||= context?.branch === null;
  if (!matches) throw new Error("Workspace branch changed during file refresh. Refresh again.");
};
const sameCursor = (a: WorkspaceFileTreeCursor, b: WorkspaceFileTreeCursor) =>
  a.viewId === b.viewId && a.revision === b.revision;
/** A patch needs its exact base; null tells the caller to start a full read. */
const applyRefresh = (
  prior: WorkspaceFileTreeView | undefined,
  result: WorkspaceFileTreeRefreshResult,
): WorkspaceFileTreeView | null => {
  if (result.kind === "reset_required") return null;
  if (result.kind === "snapshot") return result;
  if (result.cursor.viewId !== result.base.viewId || result.cursor.revision < result.base.revision)
    throw new Error("File refresh returned an invalid cursor.");
  if (!prior?.cursor || !sameCursor(prior.cursor, result.base)) return null;
  if (
    result.rootPath !== prior.rootPath ||
    JSON.stringify(result.context) !== JSON.stringify(prior.context)
  )
    throw new Error("File refresh context does not match its base view.");
  if (result.kind === "unchanged") return { ...prior, cursor: result.cursor };
  const removals = new Set(result.removals);
  const upserts = new Map(result.upserts.map((entry) => [entry.path, entry]));
  if (
    removals.size !== result.removals.length ||
    upserts.size !== result.upserts.length ||
    result.upserts.some((entry) => removals.has(entry.path))
  )
    throw new Error("File refresh contains duplicate or conflicting paths.");
  const entries = prior.entries
    .filter((entry) => !removals.has(entry.path))
    .map((entry) => {
      const replacement = upserts.get(entry.path);
      upserts.delete(entry.path);
      return replacement ?? entry;
    });
  return {
    rootPath: result.rootPath,
    context: result.context,
    cursor: result.cursor,
    entries: orderPatchedEntries(entries, [...upserts.values()]),
  };
};

type LoweredFileTreeEntry = { entry: WorkspaceFileTreeEntry; lower: string };

const orderPatchedEntries = (
  entries: WorkspaceFileTreeEntry[],
  additions: WorkspaceFileTreeEntry[],
): WorkspaceFileTreeEntry[] => {
  // The device locale can change between patches. Reuse the collator within this patch.
  // react-doctor-disable-next-line react-doctor/js-hoist-intl
  const comparePath = new Intl.Collator().compare;
  const compareEntries = (
    a: WorkspaceFileTreeEntry,
    aLower: string,
    b: WorkspaceFileTreeEntry,
    bLower: string,
  ): number => {
    if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
    return comparePath(aLower, bLower) || comparePath(a.path, b.path);
  };
  const compareLowered = (a: LoweredFileTreeEntry, b: LoweredFileTreeEntry): number =>
    compareEntries(a.entry, a.lower, b.entry, b.lower);
  const sortedAdditions = additions
    .map((entry) => ({ entry, lower: entry.path.toLowerCase() }))
    .sort(compareLowered);
  const sortAll = (): WorkspaceFileTreeEntry[] =>
    entries
      .map((entry) => ({ entry, lower: entry.path.toLowerCase() }))
      .concat(sortedAdditions)
      .sort(compareLowered)
      .map(({ entry }) => entry);

  const merged: WorkspaceFileTreeEntry[] | null = sortedAdditions.length > 0 ? [] : null;
  let previous: WorkspaceFileTreeEntry | undefined;
  let previousLower = "";
  let next = 0;
  let addition = sortedAdditions[next];
  for (const entry of entries) {
    const entryLower = entry.path.toLowerCase();
    // A snapshot can use the host's locale. A replacement can also change the entry kind.
    if (previous && compareEntries(previous, previousLower, entry, entryLower) > 0) {
      return sortAll();
    }
    if (merged) {
      while (addition && compareEntries(addition.entry, addition.lower, entry, entryLower) < 0) {
        merged.push(addition.entry);
        next += 1;
        addition = sortedAdditions[next];
      }
      merged.push(entry);
    }
    previous = entry;
    previousLower = entryLower;
  }
  if (!merged) return entries;
  for (; next < sortedAdditions.length; next += 1) merged.push(sortedAdditions[next]!.entry);
  return merged;
};
