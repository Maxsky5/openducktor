import { createContext } from "react";

/** The citation owner key of the chat whose composer takes new citations, or null. */
export const ChatCitationOwnerContext = createContext<string | null>(null);
