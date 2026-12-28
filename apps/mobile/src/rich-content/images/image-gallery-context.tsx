import {
  createContext,
  type PropsWithChildren,
  type ReactElement,
  use,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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

/**
 * Hosts ONE full-screen swipe and pinch-to-zoom image gallery modal at the connection tree level
 * so recycled FlashList rows never mount modals of their own.
 */
export function ImageGalleryProvider({ children }: PropsWithChildren): ReactElement {
  const files = useResourceFiles();
  const [session, setSession] = useState<ImageGallerySession | null>(null);
  const nextSessionIdRef = useRef(0);

  const openGallery = useCallback((items: readonly ImageGalleryItem[], initialIndex = 0): void => {
    if (items.length === 0) return;
    nextSessionIdRef.current += 1;
    setSession({
      id: nextSessionIdRef.current,
      items,
      initialIndex: clampGalleryIndex(initialIndex, items.length),
    });
  }, []);

  const closeGallery = useCallback((): void => {
    setSession(null);
  }, []);

  useLayoutEffect(() => {
    if (!session) return;
    const releases = session.items
      .filter((item) => item.uri.startsWith("file:"))
      .map((item) => files.retain(item.uri));
    return () => {
      for (const release of releases) release();
    };
  }, [files, session]);

  const value = useMemo<ImageGalleryContextValue>(() => ({ openGallery }), [openGallery]);

  return (
    <ImageGalleryContext value={value}>
      {children}
      <ImageGalleryModal session={session} onClose={closeGallery} />
    </ImageGalleryContext>
  );
}

export const useImageGallery = (): ImageGalleryContextValue => {
  const gallery = use(ImageGalleryContext);
  if (gallery === null) throw new Error("useImageGallery needs an ImageGalleryProvider above it.");
  return gallery;
};
