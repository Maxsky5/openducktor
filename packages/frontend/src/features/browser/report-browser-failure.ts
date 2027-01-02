import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { toast } from "sonner";

/** Shows a failed browser action as an error toast. */
export const reportBrowserFailure = (title: string) => (cause: unknown) => {
  toast.error(title, { description: errorMessage(cause) });
};
