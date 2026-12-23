import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { ClientFeedback } from "@openducktor/frontend-core/platform/client-feedback";
import type { ClientStorage } from "@openducktor/frontend-core/platform/client-storage";
import { SESSION_SCOPE_KEY } from "@/device-data/device-records";

/** The desktop session list scope: the selected workspace, or every open workspace. */
export type SessionScope = "current" | "all";

/**
 * The scope that the user chose last for this host. Each saved host has its own storage, so each
 * host keeps its own choice. Without a choice, the list shows every open workspace.
 */
export const readSessionScope = (storage: ClientStorage): SessionScope =>
  storage.getItem(SESSION_SCOPE_KEY) === "current" ? "current" : "all";

/**
 * Saves the scope that the user chose. When the device cannot write it, this tells the user what
 * to do and returns false, so the list keeps the scope that it has.
 */
export const saveSessionScope = (
  storage: ClientStorage,
  feedback: ClientFeedback,
  scope: SessionScope,
): boolean => {
  try {
    storage.setItem(SESSION_SCOPE_KEY, scope);
    return true;
  } catch (cause) {
    feedback.show("error", "Could not save the session list scope", {
      description: `Choose the scope again. If it fails again, free storage on this device. ${errorMessage(cause)}`,
    });
    return false;
  }
};
