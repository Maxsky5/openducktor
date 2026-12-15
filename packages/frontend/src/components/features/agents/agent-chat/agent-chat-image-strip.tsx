import type { LocalImageReadResult, RunnerId } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  areToolImageSourcesEqual,
  type DeferredToolImage,
  type LocalFileToolImage,
  type ToolImageSource,
} from "@openducktor/frontend-core/sessions/messages/tool-images";
import {
  type DeferredToolImageResolutionMap,
  EMPTY_DEFERRED_RESOLUTIONS,
  useDeferredToolImages,
} from "@openducktor/frontend-core/sessions/messages/use-deferred-tool-images";
import {
  type QueryClient,
  QueryClientContext,
  useQueries,
  type UseQueryResult,
} from "@tanstack/react-query";
import { AlertTriangle, ChevronLeft, ChevronRight } from "lucide-react";
import {
  memo,
  type ReactElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { useDialogPresence } from "@/components/ui/dialog";
import { MediaPreviewDialog, type MediaPreviewItem } from "@/components/ui/media-preview-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { OnSessionViewHide } from "@/features/session-navigation/session-view-visibility";
import { cn } from "@/lib/utils";
import {
  getKnownLocalImageDimensions,
  localImageQueryOptions,
  localImageThumbnailUrl,
  localImageUrl,
} from "@/state/queries/local-images";
import { useChatFileLinks } from "./agent-chat-file-link-context";
import "./agent-chat-image-strip.css";

type LocalImageQueryResult = UseQueryResult<LocalImageReadResult, Error>;

type LocalTileQueryState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly src: string;
      readonly thumbnailSrc?: string | undefined;
      readonly mediaType: string;
      readonly width?: number | undefined;
      readonly height?: number | undefined;
    };

type ResolvedTile =
  | {
      kind: "loading";
      id: string;
      label: string;
      pending: boolean;
      aspectRatio?: number | undefined;
    }
  | {
      kind: "error";
      id: string;
      label: string;
      message: string;
    }
  | {
      kind: "ready";
      id: string;
      label: string;
      src: string;
      thumbnailSrc?: string | undefined;
      mediaType?: string | undefined;
      filePath?: string | undefined;
      width?: number | undefined;
      height?: number | undefined;
      unavailableLabel?: string | undefined;
    };

export type AgentChatImageStripProps = {
  images: readonly ToolImageSource[];
  /** Runner that owns `local_file` reads for this session. */
  runnerId: RunnerId | null;
  /** Accessible label for the image strip region. */
  label?: string | undefined;
  /** Fallback title for the lightbox dialog. */
  dialogTitle?: string | undefined;
  /** Optional custom error shown when `local_file` images cannot load without a runner. */
  missingRunnerError?: string | undefined;
  className?: string | undefined;
};

export type AgentChatImageStripFrameState = {
  readonly count: number;
  readonly readyCount: number;
  readonly allFailedError: string | null;
  readonly openGallery: () => void;
  readonly strip: ReactElement | null;
};

type AgentChatImageStripFrameProps = AgentChatImageStripProps & {
  children: (state: AgentChatImageStripFrameState) => ReactElement;
};

type AgentChatImageStripInternalProps = AgentChatImageStripProps & {
  renderFrame?: ((state: AgentChatImageStripFrameState) => ReactElement) | undefined;
};

type AgentChatImageStripWithQueriesProps = AgentChatImageStripInternalProps & {
  queryClient: QueryClient;
  localSources: readonly LocalFileToolImage[];
  deferredSources: readonly DeferredToolImage[];
};

type LocalTileQueryMap = Readonly<Record<string, LocalTileQueryState>>;

type AgentChatImageStripViewProps = AgentChatImageStripInternalProps & {
  hasLocalQueryClient: boolean;
  localQueryById: LocalTileQueryMap;
  deferredById: DeferredToolImageResolutionMap;
};

const EMPTY_LOCAL_QUERIES: LocalTileQueryMap = {};
const EMPTY_LOCAL_QUERY_CONFIGS: readonly [] = [];
const NOOP = (): void => {};
const DEFAULT_MISSING_RUNNER_ERROR =
  "The session runner is unavailable, so this image cannot load.";

const areImageStripPropsEqual = (
  previous: AgentChatImageStripProps,
  next: AgentChatImageStripProps,
): boolean =>
  previous.runnerId === next.runnerId &&
  previous.label === next.label &&
  previous.dialogTitle === next.dialogTitle &&
  previous.missingRunnerError === next.missingRunnerError &&
  previous.className === next.className &&
  areToolImageSourcesEqual(previous.images, next.images);

const clampRatio = (width: number, height: number): number =>
  Math.min(2.2, Math.max(0.72, width / height));

const resolveDesktopStripTile = (
  source: ToolImageSource,
  runnerId: RunnerId | null,
  hasLocalQueryClient: boolean,
  localQueryById: LocalTileQueryMap,
  deferredById: DeferredToolImageResolutionMap,
  missingRunnerError: string,
): ResolvedTile => {
  switch (source.kind) {
    case "unavailable":
      return { kind: "error", id: source.id, label: source.name, message: source.reason };
    case "data_uri":
      return {
        kind: "ready",
        id: source.id,
        label: source.name,
        src: source.uri,
        mediaType: source.mediaType,
        filePath: source.filePath,
        width: source.width,
        height: source.height,
        unavailableLabel: source.unavailableLabel,
      };
    case "deferred_tool_image": {
      const resolved = deferredById[source.id];
      if (resolved?.kind === "ready") {
        return {
          kind: "ready",
          id: source.id,
          label: source.name,
          src: resolved.uri,
          mediaType: source.mediaType,
        };
      }
      if (resolved?.kind === "error") {
        return { kind: "error", id: source.id, label: source.name, message: resolved.message };
      }
      if (!hasLocalQueryClient) {
        return {
          kind: "error",
          id: source.id,
          label: source.name,
          message: "Image preview unavailable in this view.",
        };
      }
      return { kind: "loading", id: source.id, label: source.name, pending: false };
    }
    case "local_file": {
      const known = getKnownLocalImageDimensions(source.path);
      const knownAspectRatio = known ? clampRatio(known.width, known.height) : undefined;
      if (source.pending) {
        return {
          kind: "loading",
          id: source.id,
          label: source.name,
          pending: true,
          aspectRatio: knownAspectRatio,
        };
      }
      if (runnerId === null || !hasLocalQueryClient) {
        return {
          kind: "error",
          id: source.id,
          label: source.name,
          message: missingRunnerError,
        };
      }
      const query = localQueryById[source.id];
      if (query?.kind === "error") {
        return {
          kind: "error",
          id: source.id,
          label: source.name,
          message: query.message,
        };
      }
      if (query?.kind === "ready") {
        return {
          kind: "ready",
          id: source.id,
          label: source.name,
          src: query.src,
          thumbnailSrc: query.thumbnailSrc,
          mediaType: query.mediaType,
          filePath: source.path,
          width: query.width,
          height: query.height,
        };
      }
      return {
        kind: "loading",
        id: source.id,
        label: source.name,
        pending: false,
        aspectRatio: knownAspectRatio,
      };
    }
  }
};

function partitionSources(images: readonly ToolImageSource[]) {
  const localSources: LocalFileToolImage[] = [];
  const deferredSources: DeferredToolImage[] = [];
  for (const image of images) {
    if (image.kind === "local_file") localSources.push(image);
    else if (image.kind === "deferred_tool_image") deferredSources.push(image);
  }
  return { localSources, deferredSources };
}

function AgentChatImageStripRoot(props: AgentChatImageStripInternalProps): ReactElement {
  const queryClient = useContext(QueryClientContext);
  const { localSources, deferredSources } = useMemo(
    () => partitionSources(props.images),
    [props.images],
  );

  // Always keep the query wrapper mounted when a QueryClient exists so streaming transitions
  // (such as a sibling Read completing) never unmount the strip view or close an open lightbox.
  if (queryClient !== undefined) {
    return (
      <AgentChatImageStripWithQueries
        {...props}
        queryClient={queryClient}
        localSources={localSources}
        deferredSources={deferredSources}
      />
    );
  }
  return (
    <AgentChatImageStripView
      {...props}
      hasLocalQueryClient={false}
      localQueryById={EMPTY_LOCAL_QUERIES}
      deferredById={EMPTY_DEFERRED_RESOLUTIONS}
    />
  );
}

/**
 * Horizontal scrollable image strip for tool runs and tool calls. Shows compact framed thumbnails
 * with inline Previous/Next controls when overflowing, and opens the full lightbox carousel on click.
 */
export const AgentChatImageStrip = memo(function AgentChatImageStrip(
  props: AgentChatImageStripProps,
): ReactElement | null {
  if (props.images.length === 0) return null;
  return <AgentChatImageStripRoot {...props} />;
}, areImageStripPropsEqual);

/**
 * Resolves a tool card's images once and hands summary state (ready count, all-failed error,
 * gallery opener, and the rendered strip) to a parent card such as `ActionToolCard`.
 */
export function AgentChatImageStripFrame({
  children,
  ...props
}: AgentChatImageStripFrameProps): ReactElement {
  if (props.images.length === 0) {
    return children({
      count: 0,
      readyCount: 0,
      allFailedError: null,
      openGallery: NOOP,
      strip: null,
    });
  }
  return <AgentChatImageStripRoot {...props} renderFrame={children} />;
}

/**
 * Reads `local_file` and `deferred_tool_image` sources directly via TanStack Query so cached
 * images paint on the first render with no intermediate state mirror or loading flash.
 */
function AgentChatImageStripWithQueries({
  queryClient,
  localSources,
  deferredSources,
  runnerId,
  ...props
}: AgentChatImageStripWithQueriesProps): ReactElement {
  const localQueryConfigs = useMemo(() => {
    if (runnerId === null || localSources.length === 0) return EMPTY_LOCAL_QUERY_CONFIGS;
    return localSources.map((source) => ({
      ...localImageQueryOptions(runnerId, source.path),
      enabled: !source.pending,
    }));
  }, [localSources, runnerId]);

  const combineLocal = useCallback(
    (results: readonly LocalImageQueryResult[]) => {
      if (localSources.length === 0) return EMPTY_LOCAL_QUERIES;
      const byId: Record<string, LocalTileQueryState> = {};
      for (let index = 0; index < localSources.length; index += 1) {
        const source = localSources[index];
        const query = results[index];
        if (!source || !query) continue;
        if (query.isError) {
          byId[source.id] = { kind: "error", message: errorMessage(query.error) };
        } else if (query.isSuccess) {
          byId[source.id] = {
            kind: "ready",
            src: localImageUrl(
              query.data,
              runnerId ? { client: queryClient, runnerId, path: source.path } : undefined,
            ),
            thumbnailSrc: localImageThumbnailUrl(query.data),
            mediaType: query.data.mediaType,
            width: query.data.width,
            height: query.data.height,
          };
        } else {
          byId[source.id] = { kind: "loading" };
        }
      }
      return byId;
    },
    [localSources, queryClient, runnerId],
  );

  const localQueryById = useQueries({ queries: localQueryConfigs, combine: combineLocal });
  const deferredById = useDeferredToolImages(deferredSources, deferredSources.length > 0);

  return (
    <AgentChatImageStripView
      {...props}
      runnerId={runnerId}
      hasLocalQueryClient
      localQueryById={localQueryById}
      deferredById={deferredById}
    />
  );
}

const AgentChatImageStripView = memo(function AgentChatImageStripView({
  images,
  runnerId,
  label = "Tool images",
  dialogTitle = "Images",
  missingRunnerError = DEFAULT_MISSING_RUNNER_ERROR,
  className,
  hasLocalQueryClient,
  localQueryById,
  deferredById,
  renderFrame,
}: AgentChatImageStripViewProps): ReactElement {
  const chatFileLinks = useChatFileLinks();
  const trackRef = useRef<HTMLDivElement>(null);
  const prevButtonRef = useRef<HTMLButtonElement>(null);
  const nextButtonRef = useRef<HTMLButtonElement>(null);
  const [scrollEdges, setScrollEdges] = useState({ canPrev: false, canNext: false });
  const [openInitialIndex, setOpenInitialIndex] = useState<number | null>(null);
  const dialogMounted = useDialogPresence(openInitialIndex !== null);

  const resolvedTiles = useMemo<ResolvedTile[]>(
    () =>
      images.map((source) =>
        resolveDesktopStripTile(
          source,
          runnerId,
          hasLocalQueryClient,
          localQueryById,
          deferredById,
          missingRunnerError,
        ),
      ),
    [deferredById, hasLocalQueryClient, images, localQueryById, missingRunnerError, runnerId],
  );

  const { readyCount, allFailedError } = useMemo(() => {
    let ready = 0;
    let failed = 0;
    let firstError: string | null = null;
    for (const tile of resolvedTiles) {
      if (tile.kind === "ready") {
        ready += 1;
      } else if (tile.kind === "error") {
        failed += 1;
        if (firstError === null) firstError = tile.message;
      }
    }
    return {
      readyCount: ready,
      allFailedError:
        resolvedTiles.length > 0 && failed === resolvedTiles.length ? firstError : null,
    };
  }, [resolvedTiles]);

  // Build lightbox items and file-link closures only while the preview dialog is mounted.
  const galleryItems = useMemo<MediaPreviewItem[]>(() => {
    if (!dialogMounted) return [];
    const items: MediaPreviewItem[] = [];
    for (const tile of resolvedTiles) {
      if (tile.kind !== "ready") continue;
      const item: Extract<MediaPreviewItem, { kind: "image" }> = {
        id: tile.id,
        kind: "image",
        src: tile.src,
        alt: tile.label,
        title: tile.label,
      };
      if (tile.thumbnailSrc) item.thumbnailSrc = tile.thumbnailSrc;
      if (tile.mediaType) item.mediaType = tile.mediaType;
      if (tile.unavailableLabel) item.unavailableLabel = tile.unavailableLabel;
      if (tile.filePath) {
        item.filePath = tile.filePath;
        if (chatFileLinks) {
          const pathToOpen = tile.filePath;
          item.onOpenFile = (trigger) => chatFileLinks.openFile(pathToOpen, trigger);
        }
      }
      if (tile.width !== undefined) item.width = tile.width;
      if (tile.height !== undefined) item.height = tile.height;
      items.push(item);
    }
    return items;
  }, [chatFileLinks, dialogMounted, resolvedTiles]);

  const openFirstReady = useCallback(() => {
    if (readyCount > 0) setOpenInitialIndex(0);
  }, [readyCount]);

  const openTileById = useCallback(
    (tileId: string) => {
      let readyIndex = 0;
      for (const tile of resolvedTiles) {
        if (tile.kind !== "ready") continue;
        if (tile.id === tileId) {
          setOpenInitialIndex(readyIndex);
          return;
        }
        readyIndex += 1;
      }
      setOpenInitialIndex(0);
    },
    [resolvedTiles],
  );

  const updateScrollEdges = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    const maxScroll = track.scrollWidth - track.clientWidth;
    const canPrev = track.scrollLeft > 2;
    const canNext = maxScroll > 2 && track.scrollLeft < maxScroll - 2;
    setScrollEdges((previous) =>
      previous.canPrev === canPrev && previous.canNext === canNext
        ? previous
        : { canPrev, canNext },
    );
  }, []);

  useLayoutEffect(() => {
    updateScrollEdges();
    const track = trackRef.current;
    if (!track || !globalThis.ResizeObserver) return;
    const observer = new ResizeObserver(() => updateScrollEdges());
    observer.observe(track);
    return () => observer.disconnect();
  }, [resolvedTiles.length, updateScrollEdges]);

  // If the focused arrow disables at an edge, move focus to the opposite arrow or the strip track.
  useEffect(() => {
    if (!scrollEdges.canPrev && document.activeElement === prevButtonRef.current) {
      if (scrollEdges.canNext) nextButtonRef.current?.focus();
      else trackRef.current?.focus();
    } else if (!scrollEdges.canNext && document.activeElement === nextButtonRef.current) {
      if (scrollEdges.canPrev) prevButtonRef.current?.focus();
      else trackRef.current?.focus();
    }
  }, [scrollEdges.canNext, scrollEdges.canPrev]);

  const isOverflowing = scrollEdges.canPrev || scrollEdges.canNext;

  const scrollByDirection = (direction: -1 | 1): void => {
    const track = trackRef.current;
    if (!track) return;
    const distance = Math.max(200, Math.round(track.clientWidth * 0.75));
    track.scrollBy({ left: direction * distance });
  };

  const stripElement = (
    <div role="region" aria-label={label} className={cn("relative mt-1.5 min-w-0", className)}>
      <div
        ref={trackRef}
        tabIndex={isOverflowing ? 0 : undefined}
        onScroll={updateScrollEdges}
        className="agent-chat-image-strip-track flex items-stretch gap-2 py-0.5 outline-none focus-visible:rounded-lg focus-visible:ring-2 focus-visible:ring-ring"
      >
        {resolvedTiles.map((tile) => {
          if (tile.kind === "loading") {
            return (
              <div
                key={tile.id}
                role="status"
                aria-label={tile.pending ? `Reading ${tile.label}` : `Loading ${tile.label}`}
                style={tile.aspectRatio ? { aspectRatio: String(tile.aspectRatio) } : undefined}
                className={cn(
                  "flex h-36 shrink-0 overflow-hidden rounded-lg border border-border bg-card",
                  !tile.aspectRatio && "w-48",
                )}
              >
                <Skeleton className="size-full rounded-none motion-reduce:animate-none" />
              </div>
            );
          }

          if (tile.kind === "error") {
            return (
              <div
                key={tile.id}
                role="alert"
                title={tile.message}
                className="flex h-36 w-48 shrink-0 flex-col justify-start gap-1 overflow-hidden rounded-lg border border-destructive-border bg-destructive-surface p-2.5 text-destructive-surface-foreground"
              >
                <div className="flex items-center gap-1.5 text-[11px] font-medium">
                  <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="min-w-0 truncate">{tile.label}</span>
                </div>
                <p className="line-clamp-5 text-[11px] leading-4 opacity-90">{tile.message}</p>
              </div>
            );
          }

          const naturalRatio = tile.width && tile.height ? tile.width / tile.height : undefined;
          const aspectRatio =
            naturalRatio !== undefined ? Math.min(2.2, Math.max(0.72, naturalRatio)) : undefined;
          // Ultra-wide captures (> 2.2:1) fit inside the frame with object-contain so edge text
          // and buttons are never clipped horizontally; standard and portrait captures fill cleanly.
          const isUltraWide = naturalRatio !== undefined && naturalRatio > 2.2;

          return (
            <button
              key={tile.id}
              type="button"
              aria-label={`Open ${tile.label}`}
              title={tile.filePath ?? tile.label}
              onClick={() => openTileById(tile.id)}
              className="flex h-36 shrink-0 cursor-zoom-in overflow-hidden rounded-lg border border-border bg-card shadow-2xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div
                style={aspectRatio ? { aspectRatio: String(aspectRatio) } : undefined}
                className={cn(
                  "flex h-full items-center justify-center overflow-hidden bg-muted/40",
                  !aspectRatio && "min-w-28 max-w-72",
                )}
              >
                <img
                  src={tile.thumbnailSrc ?? tile.src}
                  alt={tile.label}
                  width={tile.width}
                  height={tile.height}
                  decoding="sync"
                  onLoad={updateScrollEdges}
                  className={cn(
                    "h-full w-full",
                    aspectRatio && !isUltraWide ? "object-cover object-top" : "object-contain",
                  )}
                />
              </div>
            </button>
          );
        })}
      </div>

      {isOverflowing ? (
        <>
          <Button
            ref={prevButtonRef}
            type="button"
            variant="secondary"
            size="icon"
            aria-label="Scroll images left"
            disabled={!scrollEdges.canPrev}
            onClick={() => scrollByDirection(-1)}
            className={cn(
              "absolute left-1.5 top-1/2 z-10 size-8 -translate-y-1/2 rounded-full border border-border bg-card/95 text-foreground shadow-sm transition-opacity duration-150 hover:bg-card motion-reduce:transition-none",
              !scrollEdges.canPrev && "pointer-events-none opacity-0 disabled:opacity-0",
            )}
          >
            <ChevronLeft aria-hidden="true" className="size-4" />
          </Button>
          <Button
            ref={nextButtonRef}
            type="button"
            variant="secondary"
            size="icon"
            aria-label="Scroll images right"
            disabled={!scrollEdges.canNext}
            onClick={() => scrollByDirection(1)}
            className={cn(
              "absolute right-1.5 top-1/2 z-10 size-8 -translate-y-1/2 rounded-full border border-border bg-card/95 text-foreground shadow-sm transition-opacity duration-150 hover:bg-card motion-reduce:transition-none",
              !scrollEdges.canNext && "pointer-events-none opacity-0 disabled:opacity-0",
            )}
          >
            <ChevronRight aria-hidden="true" className="size-4" />
          </Button>
        </>
      ) : null}

      {/* Mount with the strip so StrictMode's initial effect cleanup does not close a freshly opened dialog. */}
      <OnSessionViewHide onHide={() => setOpenInitialIndex(null)} />
      {dialogMounted && galleryItems.length > 0 ? (
        <MediaPreviewDialog
          open={openInitialIndex !== null}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setOpenInitialIndex(null);
          }}
          title={dialogTitle}
          description="Preview of the images from this tool step."
          media={galleryItems}
          initialIndex={openInitialIndex ?? 0}
        />
      ) : null}
    </div>
  );

  if (renderFrame) {
    return renderFrame({
      count: images.length,
      readyCount,
      allFailedError,
      openGallery: openFirstReady,
      strip: allFailedError ? null : stripElement,
    });
  }

  return stripElement;
});
