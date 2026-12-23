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

export const saveSessionScope = (storage: ClientStorage, scope: SessionScope): void => {
  storage.setItem(SESSION_SCOPE_KEY, scope);
};
