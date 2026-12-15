import {
  createContext,
  type PropsWithChildren,
  type ReactElement,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ResourceFiles } from "@/platform/resource-files";
import { useResourceFiles } from "@/platform/resource-files-context";
import {
  clampGalleryIndex,
  type ImageGalleryItem,
  type ImageGallerySession,
} from "./gallery-model";
import { ImageGalleryModal } from "./image-gallery-modal";

export type ImageGalleryContextValue = {
  openGallery: (items: readonly ImageGalleryItem[], initialIndex?: number) => void;
};

const ImageGalleryContext = createContext<ImageGalleryContextValue | null>(null);

const retainGalleryFiles = (
  files: ResourceFiles,
  items: readonly ImageGalleryItem[],
): readonly (() => void)[] => {
  const releases: (() => void)[] = [];
  for (const item of items) {
    if (item.uri.startsWith("file:")) {
      releases.push(files.retain(item.uri));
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
 * Hosts ONE full-screen swipe and pinch-to-zoom image gallery modal at the connection tree level
 * so recycled FlashList rows never mount modals of their own.
 */
export function ImageGalleryProvider({ children }: PropsWithChildren): ReactElement {
  const files = useResourceFiles();
  const [session, setSession] = useState<ImageGallerySession | null>(null);
  const nextSessionIdRef = useRef(0);
  const handoffReleasesRef = useRef<readonly (() => void)[]>([]);

  const openGallery = useCallback(
    (items: readonly ImageGalleryItem[], initialIndex = 0): void => {
      if (items.length === 0) return;
      // Pin local cache files synchronously so a refresh cannot delete them before the modal commits.
      const nextReleases = retainGalleryFiles(files, items);
      const previousHandoff = handoffReleasesRef.current;
      handoffReleasesRef.current = nextReleases;
      releaseAll(previousHandoff);
      nextSessionIdRef.current += 1;
      setSession({
        id: nextSessionIdRef.current,
        items,
        initialIndex: clampGalleryIndex(initialIndex, items.length),
      });
    },
    [files],
  );

  const closeGallery = useCallback((): void => {
    const pending = handoffReleasesRef.current;
    handoffReleasesRef.current = [];
    releaseAll(pending);
    setSession(null);
  }, []);

  useEffect(() => {
    const activeReleases = session ? retainGalleryFiles(files, session.items) : [];
    const pending = handoffReleasesRef.current;
    handoffReleasesRef.current = [];
    releaseAll(pending);
    return () => {
      releaseAll(activeReleases);
    };
  }, [files, session]);

  useEffect(
    () => () => {
      const pending = handoffReleasesRef.current;
      handoffReleasesRef.current = [];
      releaseAll(pending);
    },
    [],
  );

  const value = useMemo<ImageGalleryContextValue>(() => ({ openGallery }), [openGallery]);

  return (
    <ImageGalleryContext value={value}>
      {children}
      <ImageGalleryModal session={session} onClose={closeGallery} />
    </ImageGalleryContext>
  );
}

export const useOptionalImageGallery = (): ImageGalleryContextValue | null =>
  use(ImageGalleryContext);
