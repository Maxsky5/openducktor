import { type ReactElement, useCallback, useMemo } from "react";
import { View } from "react-native";
import { useOptionalIsDemo } from "@/host-session/active-session-context";
import type { ResourceFile } from "@/platform/resource-files";
import { Callout } from "@/ui/callout";
import { FittedImage } from "../images/fitted-image";
import { HostImage, ImagePlaceholder } from "../images/host-image";
import { useImageGallery } from "../images/image-gallery-context";
import { classifyImageSource } from "../images/image-source";
import { IssueImage } from "../images/issue-image";
import { LocalHostImage } from "../images/local-host-image";
import { useInViewport } from "../viewport/use-in-viewport";
import { useMarkdownContext, useMarkdownVisible } from "./markdown-context";

const GALLERY_HINT = "Opens the full-screen image gallery.";
const BROWSER_HINT = "Opens the image in the browser.";

/**
 * A Markdown image: a task image, a host local image file, a source issue image, a web image, or
 * the reason it does not show. It loads near the list viewport and releases away from it, while
 * its placeholder keeps its height. A tap opens host images in the full-screen swipe/zoom gallery
 * (with Copy & Share) and web images in the browser.
 */
export function MarkdownImage({ url, alt }: { url: string; alt: string }): ReactElement {
  const { ref: viewportRef, onLayout, inView } = useInViewport(useMarkdownVisible());
  return (
    <View ref={viewportRef} onLayout={onLayout}>
      <MarkdownImageContent url={url} alt={alt} inView={inView} />
    </View>
  );
}

function MarkdownImageContent({
  url,
  alt,
  inView,
}: {
  url: string;
  alt: string;
  inView: boolean;
}): ReactElement {
  const { imageContext, workingDirectory, runnerId, stagedImages } = useMarkdownContext();
  const gallery = useImageGallery();
  const source = useMemo(
    () => classifyImageSource(url, imageContext, workingDirectory),
    [imageContext, url, workingDirectory],
  );
  const title = alt.length > 0 ? `Image: ${alt}` : "Image";
  const displayTitle = alt.trim() || "Image";

  const openFile = useCallback(
    (file: { uri: string; mediaType?: string }, subtitle?: string) => {
      gallery.openGallery([
        {
          id: `${url}:${file.uri}`,
          uri: file.uri,
          title: displayTitle,
          subtitle,
          mediaType: file.mediaType,
        },
      ]);
    },
    [displayTitle, gallery, url],
  );

  const localPath = source.kind === "local_file" ? source.path : undefined;
  const openLocalFile = useCallback(
    (file: ResourceFile) => openFile(file, localPath),
    [localPath, openFile],
  );

  const stagedUri = source.kind === "task_asset" ? stagedImages?.get(source.assetId) : undefined;
  const openStaged = useCallback(() => {
    if (stagedUri !== undefined) openFile({ uri: stagedUri });
  }, [openFile, stagedUri]);

  switch (source.kind) {
    case "task_asset": {
      // A staged image shows from its picked device file until the host saves it.
      if (stagedUri !== undefined) {
        return inView ? (
          <FittedImage
            uri={stagedUri}
            recyclingKey={stagedUri}
            alt={alt}
            cachePolicy="memory"
            onPress={openStaged}
            accessibilityHint={GALLERY_HINT}
          />
        ) : (
          <ImagePlaceholder alt={alt} loading={false} recyclingKey={stagedUri} />
        );
      }
      return imageContext === null ? (
        <Callout tone="info" title={title} message="This task image shows only in its task." />
      ) : (
        <HostImage
          assetId={source.assetId}
          context={imageContext}
          alt={alt}
          visible={inView}
          onPress={openFile}
          accessibilityHint={GALLERY_HINT}
        />
      );
    }
    case "local_file":
      return (
        <LocalHostImage
          path={source.path}
          alt={alt}
          runnerId={runnerId}
          visible={inView}
          onPress={openLocalFile}
          accessibilityHint={GALLERY_HINT}
        />
      );
    case "issue_image":
      return imageContext?.issue ? (
        <IssueImage
          url={source.url}
          task={imageContext}
          issue={imageContext.issue}
          alt={alt}
          visible={inView}
          onPress={openFile}
          accessibilityHint={GALLERY_HINT}
        />
      ) : (
        <Callout tone="info" title={title} message="This issue image shows only in its task." />
      );
    case "remote":
      return <RemoteMarkdownImage url={source.url} alt={alt} title={title} inView={inView} />;
    case "unsupported":
      return <Callout tone="warning" title={title} message={source.reason} />;
  }
}

/** A web image. A tap opens it in the browser. The demo sends no network request, so it shows none. */
function RemoteMarkdownImage({
  url,
  alt,
  title,
  inView,
}: {
  url: string;
  alt: string;
  title: string;
  inView: boolean;
}): ReactElement {
  const { openLink } = useMarkdownContext();
  const demo = useOptionalIsDemo();
  const open = useCallback(() => openLink(url), [openLink, url]);
  if (demo)
    return (
      <Callout
        tone="info"
        title={title}
        message="Web images do not load in the demo. Connect to a host to see them."
      />
    );
  return inView ? (
    <FittedImage
      uri={url}
      recyclingKey={url}
      alt={alt}
      cachePolicy="disk"
      onPress={open}
      accessibilityHint={BROWSER_HINT}
    />
  ) : (
    <ImagePlaceholder alt={alt} loading={false} recyclingKey={url} />
  );
}
