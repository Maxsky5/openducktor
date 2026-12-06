import { useStore } from "zustand";
import { useClientConnection } from "../connection/client-connection-react";
import type { ChatCitationStore } from "./chat-citation-store";

/** Selects from the pending citations of this host connection. */
export const useChatCitationStore = <T>(selector: (state: ChatCitationStore) => T): T =>
  useStore(useClientConnection().drafts.citations, selector);
