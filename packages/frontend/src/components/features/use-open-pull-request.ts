import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { PULL_REQUEST_OPEN_FAILED_TITLE } from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import { toast } from "sonner";
import { useOpenExternalUrl } from "@/lib/open-external-url";

/** Opens the page of a pull request in the browser, and shows a toast when it cannot. */
export const useOpenPullRequest = (): ((pullRequest: { url: string }) => void) => {
  const openExternalUrl = useOpenExternalUrl();
  return (pullRequest) => {
    void openExternalUrl(pullRequest.url).catch((error) => {
      toast.error(PULL_REQUEST_OPEN_FAILED_TITLE, { description: errorMessage(error) });
    });
  };
};
