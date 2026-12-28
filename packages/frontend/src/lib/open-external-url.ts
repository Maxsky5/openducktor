import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useCallback } from "react";
import { toast } from "sonner";
import { useShellPlatform } from "./shell-platform";

export type ExternalUrlOpener = (url: string) => Promise<void>;

export const useOpenExternalUrl = (): ExternalUrlOpener => {
  const { openExternalUrl } = useShellPlatform();
  return useCallback(
    async (url) => {
      const trimmed = url.trim();
      if (!trimmed) throw new Error("Cannot open an empty URL.");
      await openExternalUrl(trimmed);
    },
    [openExternalUrl],
  );
};

/** Opens a URL in the system browser. A failure shows a toast with `failureMessage`. */
export const useOpenExternalUrlOrToast = (): ((url: string, failureMessage: string) => void) => {
  const openExternalUrl = useOpenExternalUrl();
  return useCallback(
    (url, failureMessage) => {
      void openExternalUrl(url).catch((cause: unknown) => {
        toast.error(failureMessage, { description: errorMessage(cause) });
      });
    },
    [openExternalUrl],
  );
};
