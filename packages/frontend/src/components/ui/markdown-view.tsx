/**
 * The Markdown view of the app. `@pierre/words` parses and renders the text into its own DOM, so a
 * long document or a streamed reply renders in a fraction of a millisecond. The view adds what
 * Words leaves to the app: link and diagram clicks, task checkboxes, and images that the host loads.
 */
import { mayHoldSessionLink, type TaskAssetRenderContext } from "@openducktor/contracts";
import { basenameForPath } from "@openducktor/path-support";
import type { HtmlOptions, PluginConfig } from "@pierre/words/html";
import { Markdown, type MarkdownProps, type ReactiveIslands } from "@pierre/words/react";
import type { MouseEvent, ReactElement } from "react";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { retainCachedImageUrl } from "@/lib/image-object-url";
import { useShellPlatform } from "@/lib/shell-platform";
import { cn } from "@/lib/utils";
import { Dialog } from "./dialog";
import { useDialogPresence } from "./dialog-presence";
import { mountFileTypeIconSpriteForLinks } from "./file-type-icons";
import { codeHighlighter, mayHaveCodeFence } from "./markdown-code";
import {
  createDiagramRenderer,
  DIAGRAM_ATTRIBUTE,
  mayHaveDiagram,
  useDiagramRenderer,
} from "./markdown-diagram";
import { MarkdownHostImage } from "./markdown-host-image";
import {
  type HostImageOptions,
  isHostImage,
  type MarkdownImageSource,
  type MarkdownLocalImageContext,
} from "./markdown-host-image-kind";
import {
  autolinkSessionLinks,
  createMarkdownHooks,
  createMarkdownUrlTransform,
  HOST_IMAGE_ISLAND,
  parseSessionLinkData,
  SESSION_LINK_ISLAND,
  type MarkdownLinks,
  type MarkdownLocalLinks,
  parseHostImageData,
} from "./markdown-html";
import { IslandLink } from "./markdown-island-link";
import { MarkdownWithInlineFileLinks } from "./markdown-inline-file-view";
import { closestLink, useMarkdownLinkEvents } from "./markdown-link-events";
import { MarkdownMermaidDialog } from "./markdown-mermaid-dialog";
import {
  IMAGE_MEDIA_TYPE_ATTR,
  LOCAL_IMAGE_PATH_ATTR,
  MARKDOWN_CLASSES,
  type MarkdownRendererVariant,
} from "./markdown-variants";
import { MediaPreviewDialog, type MediaPreviewItem } from "./media-preview-dialog";

/** How the images of a view show. `label` shows each image as a chip with its text. */
export type MarkdownImages = "label" | MarkdownImageSource;

export type MarkdownViewProps = {
  markdown: string;
  /** True while the text grows at its end. Words then completes unfinished syntax. */
  streaming: boolean;
  variant: MarkdownRendererVariant;
  className?: string | undefined;
  /** Shows math and diagram fences as text, for short previews. */
  lightweight: boolean;
  links?: MarkdownLinks | undefined;
  images?: MarkdownImages | undefined;
  taskAssetContext?: Omit<TaskAssetRenderContext, "assetId"> | undefined;
  /** The local preview URLs of task assets that a draft added and did not save, by asset id. */
  stagedTaskAssets?: ReadonlyMap<string, string> | undefined;
  /** Session context for resolving repo-relative and runner-owned Markdown image paths. */
  localImageContext?: MarkdownLocalImageContext | null | undefined;
};

/*
 * Words formats a streamed reply in place only without element hooks and plugins, so each hook is
 * on only when the text can use it. These checks are cheap. They can find a hook use that is not
 * there, but they never miss one.
 */
const TASK_ITEM = /\[[ xX]\]/;
/** An inline link, a link reference, or an autolink with a scheme, such as `<file:///a.ts>`. */
const LINK = /\]\(|\]:|<[a-z][\w+.-]*:/i;

/** The open diagram, and the element that had the focus when it opened. */
type DiagramPreview = { svg: string; open: boolean; opener: HTMLElement | null };

/** The open image gallery of a Markdown message, and the element that had focus when it opened. */
type ImageGalleryPreview = {
  items: readonly MediaPreviewItem[];
  initialIndex: number;
  open: boolean;
  opener: HTMLElement | null;
};

const parsePositiveDimension = (value: string | null): number | undefined => {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const collectMarkdownGalleryImages = (
  container: HTMLElement,
  clickedImage: HTMLImageElement,
  localLinks: MarkdownLocalLinks | null,
): { items: MediaPreviewItem[]; initialIndex: number } | null => {
  const elements = Array.from(container.querySelectorAll("img")).filter((image) => {
    const src = image.currentSrc || image.getAttribute("src");
    return Boolean(src) && (image === clickedImage || image.closest("a") === null);
  });
  const initialIndex = elements.indexOf(clickedImage);
  if (initialIndex < 0) return null;
  const items = elements.map((image, index): MediaPreviewItem => {
    const src = image.currentSrc || image.getAttribute("src") || "";
    const localPath = image.getAttribute(LOCAL_IMAGE_PATH_ATTR) || undefined;
    const mediaType = image.getAttribute(IMAGE_MEDIA_TYPE_ATTR) || undefined;
    const alt = image.alt.trim() || image.title.trim() || `Image ${index + 1}`;
    const title =
      image.title.trim() ||
      image.alt.trim() ||
      (localPath ? basenameForPath(localPath) : `Image ${index + 1}`);
    const width =
      image.naturalWidth > 0
        ? image.naturalWidth
        : parsePositiveDimension(image.getAttribute("width"));
    const height =
      image.naturalHeight > 0
        ? image.naturalHeight
        : parsePositiveDimension(image.getAttribute("height"));
    const item: Extract<MediaPreviewItem, { kind: "image" }> = {
      id: `markdown-image-${index}`,
      kind: "image",
      src,
      alt,
      title,
    };
    if (localPath) {
      item.filePath = localPath;
      if (localLinks?.open) {
        const openLocal = localLinks.open;
        item.onOpenFile = (trigger) => openLocal(localPath, trigger);
      }
    }
    if (mediaType) item.mediaType = mediaType;
    if (width !== undefined) item.width = width;
    if (height !== undefined) item.height = height;
    return item;
  });
  return { items, initialIndex };
};

/**
 * Closes the diagram preview when the session view hides, because the dialog sits outside the
 * hidden view. It mounts with a view that shows diagrams, so the views without diagrams do not
 * watch the session view.
 */
function ClosesOnViewHide({ onHide }: { onHide: () => void }): null {
  useOnSessionViewHide(onHide);
  return null;
}

function DiagramPreviewDialog({
  preview,
  onClose,
}: {
  preview: DiagramPreview;
  onClose: () => void;
}): ReactElement {
  return (
    <Dialog open={preview.open} onOpenChange={(open) => !open && onClose()}>
      <MarkdownMermaidDialog
        svg={preview.svg}
        // Words writes the expand button, so the preview has no dialog trigger that Radix gives the
        // focus back to. The focus goes back to the element that opened the preview.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          preview.opener?.focus();
        }}
      />
    </Dialog>
  );
}

function useFileLinkSpriteRootId(
  markdown: string,
  streaming: boolean,
  hasLinks: boolean,
  localLinks: MarkdownLocalLinks | null,
): string | undefined {
  const markdownId = useId();
  const inlineFilePaths = localLinks?.inlineFilePaths;
  const mayHaveFileLink = hasLinks || (inlineFilePaths && markdown.includes("`"));
  const rootId = mayHaveFileLink && localLinks?.chip ? markdownId : undefined;
  // Words commits the link markup in its layout effect. Check it before the browser paints.
  useLayoutEffect(() => {
    if (rootId) mountFileTypeIconSpriteForLinks(rootId);
  }, [rootId, markdown, streaming, inlineFilePaths]);
  return rootId;
}

/**
 * The text that the view formats, with each bare session link as a Markdown link, and the island
 * that shows each session link as a chip. A view without a session link renderer keeps the text.
 */
function useMarkdownSessionLinks(markdown: string, links: MarkdownViewProps["links"]) {
  const sessionLink = links !== "text" ? links?.local?.sessionLink : undefined;
  const hasSessionLinks = sessionLink !== undefined && mayHoldSessionLink(markdown);
  const source = useMemo(
    () => (hasSessionLinks ? autolinkSessionLinks(markdown) : markdown),
    [hasSessionLinks, markdown],
  );
  const island = useMemo<ReactiveIslands | null>(
    () =>
      hasSessionLinks && sessionLink
        ? {
            [SESSION_LINK_ISLAND]: {
              render: (data) => {
                const link = parseSessionLinkData(data);
                return link ? sessionLink(link.href, link.label) : null;
              },
            },
          }
        : null,
    [hasSessionLinks, sessionLink],
  );
  return { source, island };
}

/** The islands of the view: session link chips and host images, or none. */
const markdownIslands = (
  sessionIsland: ReactiveIslands | null,
  hostImages: HostImageOptions | null,
  onHostImageClick: (image: HTMLImageElement) => void,
): ReactiveIslands | undefined => {
  const imageIsland: ReactiveIslands | null = hostImages
    ? {
        [HOST_IMAGE_ISLAND]: {
          render: (data) => {
            const image = parseHostImageData(data);
            return image ? (
              <IslandLink onImageClick={onHostImageClick}>
                <MarkdownHostImage
                  src={image.src}
                  alt={image.alt}
                  title={image.title}
                  options={hostImages}
                />
              </IslandLink>
            ) : null;
          },
        },
      }
    : null;
  if (!sessionIsland && !imageIsland) return undefined;
  return { ...sessionIsland, ...imageIsland };
};

function MarkdownImageGalleryDialog({
  preview,
  onClose,
}: {
  preview: ImageGalleryPreview;
  onClose: () => void;
}): ReactElement {
  return (
    <MediaPreviewDialog
      open={preview.open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={preview.items.length > 1 ? "Message images" : "Image preview"}
      description="Preview of the images in this message."
      media={preview.items}
      initialIndex={preview.initialIndex}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        preview.opener?.focus();
      }}
    />
  );
}

function useHostImageOptions(
  images: MarkdownImages | undefined,
  taskAssetContext: Omit<TaskAssetRenderContext, "assetId"> | undefined,
  stagedTaskAssets: ReadonlyMap<string, string> | undefined,
  localImageContext: MarkdownLocalImageContext | null | undefined,
): HostImageOptions | null {
  const { resolveTaskAssetSource } = useShellPlatform();
  const localWorkingDirectory = localImageContext?.workingDirectory ?? null;
  const localRunnerId = localImageContext?.runnerId ?? null;
  return useMemo<HostImageOptions | null>(
    () =>
      images === "label"
        ? null
        : {
            taskAssets: taskAssetContext
              ? { context: taskAssetContext, resolveTaskAssetSource }
              : null,
            stagedTaskAssets: stagedTaskAssets ?? null,
            source: images ?? null,
            localImages:
              localWorkingDirectory !== null || localRunnerId !== null
                ? { workingDirectory: localWorkingDirectory, runnerId: localRunnerId }
                : null,
          },
    [
      images,
      localRunnerId,
      localWorkingDirectory,
      resolveTaskAssetSource,
      stagedTaskAssets,
      taskAssetContext,
    ],
  );
}

const resolveDiagramSvgFromClick = (event: MouseEvent<HTMLDivElement>): SVGSVGElement | null => {
  const diagram =
    event.target instanceof Element ? event.target.closest(`[${DIAGRAM_ATTRIBUTE}]`) : null;
  const svg = diagram?.querySelector<SVGSVGElement>("svg.pele") ?? null;
  if (!svg || closestLink(event) || !event.currentTarget.contains(svg)) return null;
  return svg;
};

const resolveClickableInlineImage = (
  event: MouseEvent<HTMLDivElement>,
): HTMLImageElement | null => {
  if (
    !(event.target instanceof HTMLImageElement) ||
    closestLink(event) ||
    !event.currentTarget.contains(event.target)
  ) {
    return null;
  }
  return event.target;
};

const buildMarkdownPlugins = (
  showsCode: boolean,
  highlighter: ReturnType<typeof codeHighlighter.useModule>,
  showsDiagrams: boolean,
  diagrams: ReturnType<typeof useDiagramRenderer>,
): PluginConfig | undefined => {
  const config: PluginConfig = {};
  if (showsCode && highlighter.status === "ready") config.code = highlighter.value.plugin;
  if (showsDiagrams) config.renderers = [createDiagramRenderer(diagrams)];
  return config.code || config.renderers ? config : undefined;
};

const activeFocusElement = (): HTMLElement | null =>
  document.activeElement instanceof HTMLElement ? document.activeElement : null;

const resolveLocalLinks = (links: MarkdownLinks | undefined): MarkdownLocalLinks | null =>
  links !== "text" ? (links?.local ?? null) : null;

const resolveHookLinks = (
  links: MarkdownLinks | undefined,
  hasLinks: boolean,
  localLinks: MarkdownLocalLinks | null,
): "text" | MarkdownLocalLinks | null => {
  if (links === "text") return "text";
  return hasLinks ? localLinks : null;
};

type MarkdownPreviewController = {
  openDiagram: (svg: string, opener: HTMLElement | null) => void;
  openImageGallery: (container: HTMLElement, clickedImage: HTMLImageElement) => boolean;
};

const retainGalleryUrls = (items: readonly MediaPreviewItem[]): readonly (() => void)[] => {
  const releases: (() => void)[] = [];
  for (const item of items) {
    if (item.kind === "image" && item.src.startsWith("blob:")) {
      releases.push(retainCachedImageUrl(item.src));
    }
  }
  return releases;
};

const releaseAll = (releases: readonly (() => void)[]): void => {
  for (const release of releases) {
    release();
  }
};

/**
 * Owns diagram and image lightbox state outside `MarkdownView` so opening or closing a preview
 * never re-renders the rendered Markdown tree.
 */
const MarkdownPreviewDialogs = memo(function MarkdownPreviewDialogs({
  controllerRef,
  localLinks,
  hasPreviews,
}: {
  controllerRef: { current: MarkdownPreviewController | null };
  localLinks: MarkdownLocalLinks | null;
  hasPreviews: boolean;
}): ReactElement | null {
  const [preview, setPreview] = useState<DiagramPreview | null>(null);
  const previewMounted = useDialogPresence(preview?.open ?? false);
  const [imagePreview, setImagePreview] = useState<ImageGalleryPreview | null>(null);
  const imagePreviewMounted = useDialogPresence(imagePreview?.open ?? false);
  const handoffReleasesRef = useRef<readonly (() => void)[]>([]);

  const localLinksRef = useRef(localLinks);
  useLayoutEffect(() => {
    localLinksRef.current = localLinks;
  }, [localLinks]);

  const closePreview = useCallback((): void => {
    setPreview((current) => current && { ...current, open: false });
  }, []);

  const closeImagePreview = useCallback((): void => {
    const pending = handoffReleasesRef.current;
    handoffReleasesRef.current = [];
    releaseAll(pending);
    setImagePreview((current) => current && { ...current, open: false });
  }, []);

  const closeAllPreviews = useCallback((): void => {
    closePreview();
    closeImagePreview();
  }, [closeImagePreview, closePreview]);

  const activeGalleryItems = imagePreviewMounted && imagePreview ? imagePreview.items : null;
  useEffect(() => {
    const activeReleases = activeGalleryItems ? retainGalleryUrls(activeGalleryItems) : [];
    const pending = handoffReleasesRef.current;
    handoffReleasesRef.current = [];
    releaseAll(pending);
    return () => {
      releaseAll(activeReleases);
    };
  }, [activeGalleryItems]);

  useEffect(
    () => () => {
      const pending = handoffReleasesRef.current;
      handoffReleasesRef.current = [];
      releaseAll(pending);
    },
    [],
  );

  useLayoutEffect(() => {
    controllerRef.current = {
      openDiagram: (svg, opener) => {
        setPreview({ svg, open: true, opener });
      },
      openImageGallery: (container, clickedImage) => {
        const gallery = collectMarkdownGalleryImages(
          container,
          clickedImage,
          localLinksRef.current,
        );
        if (!gallery) return false;
        // Pin snapshotted blob URLs synchronously before the dialog commits.
        const nextReleases = retainGalleryUrls(gallery.items);
        const previousHandoff = handoffReleasesRef.current;
        handoffReleasesRef.current = nextReleases;
        releaseAll(previousHandoff);
        setImagePreview({ ...gallery, open: true, opener: activeFocusElement() });
        return true;
      },
    };
    return () => {
      controllerRef.current = null;
    };
  }, [controllerRef]);

  return (
    <>
      {hasPreviews ? <ClosesOnViewHide onHide={closeAllPreviews} /> : null}
      {previewMounted && preview ? (
        <DiagramPreviewDialog preview={preview} onClose={closePreview} />
      ) : null}
      {imagePreviewMounted && imagePreview ? (
        <MarkdownImageGalleryDialog preview={imagePreview} onClose={closeImagePreview} />
      ) : null}
    </>
  );
});

export const MarkdownView = memo(function MarkdownView({
  markdown,
  streaming,
  variant,
  className,
  lightweight,
  links,
  images,
  taskAssetContext,
  stagedTaskAssets,
  localImageContext,
}: MarkdownViewProps): ReactElement {
  const linkEvents = useMarkdownLinkEvents(links);
  const showsDiagrams = !lightweight && mayHaveDiagram(markdown);
  const diagrams = useDiagramRenderer(showsDiagrams);
  const showsCode = mayHaveCodeFence(markdown);
  const highlighter = codeHighlighter.useModule(showsCode);
  const codeFailure = showsCode && highlighter.status === "failed" ? highlighter.message : null;

  const sessionLinks = useMarkdownSessionLinks(markdown, links);
  const source = sessionLinks.source;
  const hasImages = markdown.includes("![");
  const hasTaskItems = TASK_ITEM.test(markdown);
  const hasLinks = LINK.test(source);
  const imageMode = images === "label" ? "label" : "host";
  const hostImages = useHostImageOptions(
    images,
    taskAssetContext,
    stagedTaskAssets,
    localImageContext,
  );
  const localLinks = resolveLocalLinks(links);
  const fileLinkRootId = useFileLinkSpriteRootId(markdown, streaming, hasLinks, localLinks);
  const previewControllerRef = useRef<MarkdownPreviewController | null>(null);
  const handleHostImageClick = useCallback((clickedImage: HTMLImageElement): void => {
    const container = clickedImage.closest(".markdown-body");
    if (container instanceof HTMLElement) {
      previewControllerRef.current?.openImageGallery(container, clickedImage);
    }
  }, []);
  const handlePreviewClick = useCallback((event: MouseEvent<HTMLDivElement>): boolean => {
    const svg = resolveDiagramSvgFromClick(event);
    if (svg) {
      previewControllerRef.current?.openDiagram(svg.outerHTML, activeFocusElement());
      return true;
    }
    const inlineImage = resolveClickableInlineImage(event);
    return (
      inlineImage !== null &&
      (previewControllerRef.current?.openImageGallery(event.currentTarget, inlineImage) ?? false)
    );
  }, []);

  // The URL rule is always on. Words formats in place also with it, but a change of the rule
  // formats all the text again. A label shows any image, also one whose source the browser
  // cannot load.
  const urlTransform = useMemo(
    () =>
      createMarkdownUrlTransform(
        hostImages ? (src) => isHostImage(src, hostImages) : () => true,
        localLinks,
      ),
    [hostImages, localLinks],
  );
  const hooks = useMemo(
    () =>
      createMarkdownHooks({
        links: resolveHookLinks(links, hasLinks, localLinks),
        images: hasImages ? imageMode : null,
        taskItems: hasTaskItems,
        codeFailure,
      }),
    [codeFailure, hasImages, hasLinks, hasTaskItems, imageMode, links, localLinks],
  );
  const islands = useMemo(
    () => markdownIslands(sessionLinks.island, hasImages ? hostImages : null, handleHostImageClick),
    [handleHostImageClick, hasImages, hostImages, sessionLinks.island],
  );
  const plugins = useMemo(
    () => buildMarkdownPlugins(showsCode, highlighter, showsDiagrams, diagrams),
    [diagrams, highlighter, showsCode, showsDiagrams],
  );

  // A click on a diagram or image opens its lightbox preview. Other clicks go to the links.
  const handleClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (!handlePreviewClick(event)) linkEvents.onClick(event);
  };

  const options = useMemo<Omit<HtmlOptions, "islands">>(() => {
    const next: Omit<HtmlOptions, "islands"> = {
      math: !lightweight,
      controls: false,
      lineNumbers: false,
      components: hooks,
      urlTransform,
    };
    if (plugins) next.plugins = plugins;
    return next;
  }, [hooks, lightweight, plugins, urlTransform]);

  const contentProps: Pick<MarkdownProps, "id" | "islands" | "className"> & typeof linkEvents = {
    id: fileLinkRootId,
    className: cn(MARKDOWN_CLASSES[variant], className),
    ...linkEvents,
    onClick: handleClick,
  };
  if (islands) contentProps.islands = islands;

  return (
    <>
      {localLinks?.inlineFilePaths ? (
        <MarkdownWithInlineFileLinks
          key={localLinks.inlineFilePaths}
          {...contentProps}
          options={options}
          chip={localLinks.chip}
          windows={localLinks.inlineFilePaths === "windows"}
          streaming={streaming}
        >
          {source}
        </MarkdownWithInlineFileLinks>
      ) : (
        <Markdown
          {...contentProps}
          {...options}
          mode={streaming ? "streaming" : "static"}
          isAnimating={streaming}
        >
          {source}
        </Markdown>
      )}
      <MarkdownPreviewDialogs
        controllerRef={previewControllerRef}
        localLinks={localLinks}
        hasPreviews={showsDiagrams || hasImages}
      />
    </>
  );
});
