import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { getClipboardErrorMessage } from "@/lib/clipboard";

type CopyOptions = {
  successMessage?: string | undefined;
  getSuccessDescription?: ((value: string) => string | undefined) | undefined;
  copyFailedMessage?: string | undefined;
  copyFailedDescription?: string | undefined;
  errorLogContext?: string | undefined;
};

type UseCopyToClipboardOptions = CopyOptions & { resetDelayMs?: number };

type UseCopyToClipboardResult = {
  copied: boolean;
  copyToClipboard: (value: string | Blob) => Promise<boolean>;
};

const DEFAULT_SUCCESS_MESSAGE = "Copied!";
const DEFAULT_COPY_FAILED_MESSAGE = "Copy failed";
const DEFAULT_RESET_DELAY_MS = 2000;

/**
 * Writes a value to the clipboard and shows the result in a toast. Use it where no control shows
 * a copied state, such as a menu item.
 */
export const copyWithToast = async (
  value: string | Blob,
  {
    successMessage = DEFAULT_SUCCESS_MESSAGE,
    getSuccessDescription,
    copyFailedMessage = DEFAULT_COPY_FAILED_MESSAGE,
    copyFailedDescription,
    errorLogContext,
  }: CopyOptions = {},
): Promise<boolean> => {
  try {
    if (value instanceof Blob) {
      await navigator.clipboard.write([new ClipboardItem({ [value.type]: value })]);
    } else {
      await navigator.clipboard.writeText(value);
    }
    const description = value instanceof Blob ? undefined : getSuccessDescription?.(value);
    if (description) {
      toast.success(successMessage, { description });
    } else {
      toast.success(successMessage);
    }
    return true;
  } catch (error) {
    if (errorLogContext) {
      console.error(`[${errorLogContext}] Clipboard write failed:`, error);
    }
    const message =
      error instanceof DOMException ? getClipboardErrorMessage(error) : copyFailedMessage;
    if (copyFailedDescription) {
      toast.error(message, { description: copyFailedDescription });
    } else {
      toast.error(message);
    }
    return false;
  }
};

export function useCopyToClipboard({
  successMessage,
  getSuccessDescription,
  copyFailedMessage,
  copyFailedDescription,
  resetDelayMs = DEFAULT_RESET_DELAY_MS,
  errorLogContext,
}: UseCopyToClipboardOptions = {}): UseCopyToClipboardResult {
  // Each copy increments the count, so a second copy restarts the reset delay. Zero is not copied.
  const [copyCount, setCopyCount] = useState(0);

  // The reset lives in an effect, so it starts again when a hidden `Activity` shows again.
  useEffect(() => {
    if (copyCount === 0) return;
    const timeout = setTimeout(() => setCopyCount(0), resetDelayMs);
    return () => clearTimeout(timeout);
  }, [copyCount, resetDelayMs]);

  const copyToClipboard = useCallback(
    async (value: string | Blob): Promise<boolean> => {
      const copied = await copyWithToast(value, {
        successMessage,
        getSuccessDescription,
        copyFailedMessage,
        copyFailedDescription,
        errorLogContext,
      });
      if (copied) setCopyCount((count) => count + 1);
      return copied;
    },
    [
      copyFailedMessage,
      copyFailedDescription,
      errorLogContext,
      getSuccessDescription,
      successMessage,
    ],
  );

  return {
    copied: copyCount > 0,
    copyToClipboard,
  };
}
