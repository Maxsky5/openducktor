import {
  createContext,
  type PropsWithChildren,
  type ReactElement,
  use,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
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
