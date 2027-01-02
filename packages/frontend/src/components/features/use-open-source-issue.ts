import { useOpenExternalUrlOrToast } from "@/lib/open-external-url";

/** Opens the page of a source issue in the browser, and shows a toast when it cannot. */
export const useOpenSourceIssue = (): ((sourceIssue: { url: string }) => void) => {
  const openUrl = useOpenExternalUrlOrToast();
  return ({ url }) => openUrl(url, "Failed to open source item");
};
