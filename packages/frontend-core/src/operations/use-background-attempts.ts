import { useSyncExternalStore } from "react";
import { useClientConnection } from "../connection/client-connection-react";
import type { BackgroundAttempt } from "./background-operation-store";

/** Whether the operation shows as a toast: its toast is not closed. */
export const showsOperationToast = (attempt: BackgroundAttempt): boolean => !attempt.toastDismissed;

export const useBackgroundAttempts = () => {
  const { backgroundOperations } = useClientConnection();
  return useSyncExternalStore(
    backgroundOperations.subscribe,
    backgroundOperations.getSnapshot,
    backgroundOperations.getSnapshot,
  );
};
