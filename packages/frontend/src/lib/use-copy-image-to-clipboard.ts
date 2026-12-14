import { useState } from "react";
import { toast } from "sonner";
import { useCopyToClipboard } from "./use-copy-to-clipboard";

export type CopyImageToClipboardState = {
  copied: boolean;
  isCopying: boolean;
  copyImageBlob: (resolveBlob: () => Promise<Blob> | Blob) => Promise<void>;
};

/** Copies an image Blob to the system clipboard with busy guard and toast feedback. */
export const useCopyImageToClipboard = (): CopyImageToClipboardState => {
  const [isCopying, setIsCopying] = useState(false);
  const { copied, copyToClipboard } = useCopyToClipboard({
    successMessage: "Image copied",
    copyFailedMessage: "Could not copy image",
    copyFailedDescription: "Try again or use Download to save this image.",
  });

  const copyImageBlob = async (resolveBlob: () => Promise<Blob> | Blob): Promise<void> => {
    if (isCopying) return;
    if (!navigator.clipboard?.write || !globalThis.ClipboardItem) {
      toast.error("Image copying is unavailable", {
        description: "Use Download to save this image.",
      });
      return;
    }
    setIsCopying(true);
    try {
      const resolved = resolveBlob();
      const blob = resolved instanceof Blob ? resolved : await resolved;
      await copyToClipboard(blob);
    } catch {
      toast.error("Could not copy image", {
        description: "Try again or use Download to save this image.",
      });
    } finally {
      setIsCopying(false);
    }
  };

  return { copied, isCopying, copyImageBlob };
};
