import type { SessionOpenFailure } from "@openducktor/frontend-core/sessions/session-chip";
import { toast } from "sonner";

/** Shows why a session did not open, in a toast. */
export const reportSessionOpenFailure = (failure: SessionOpenFailure): void => {
  const show = failure.tone === "warning" ? toast.warning : toast.error;
  show(failure.title, { description: failure.description });
};
