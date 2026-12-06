/**
 * The citation values that one part of the session screen gives to other parts. The composer owns
 * the chat of the citations, because it owns the draft, so it publishes the owner key of that
 * chat. The transcript publishes its citation actions, so the message queue of the composer can
 * open a cited passage.
 */
import { createContext, type ReactElement, type ReactNode, use, useState } from "react";
import type { TranscriptCitations } from "./transcript-citations-context";
import { createValueSlot, usePublishToSlot, useSlotValue, type ValueSlot } from "./value-slot";

type SessionCitationSlots = {
  readonly ownerKey: ValueSlot<string | null>;
  readonly transcript: ValueSlot<TranscriptCitations | null>;
};

const SessionCitationSlotsContext = createContext<SessionCitationSlots | null>(null);

const createSlots = (): SessionCitationSlots => ({
  ownerKey: createValueSlot<string | null>(null),
  transcript: createValueSlot<TranscriptCitations | null>(null),
});

/** Holds the citation values of one session screen. */
export function SessionCitationSlotsProvider({ children }: { children: ReactNode }): ReactElement {
  const [slots] = useState(createSlots);
  return <SessionCitationSlotsContext value={slots}>{children}</SessionCitationSlotsContext>;
}

const useSlots = (): SessionCitationSlots => {
  const slots = use(SessionCitationSlotsContext);
  if (slots === null) throw new Error("Citations need the citation slots of the session screen.");
  return slots;
};

/** Publishes the owner key of the chat of the composer, or null while the chat cannot send. */
export const usePublishCitationOwnerKey = (ownerKey: string | null): void =>
  usePublishToSlot(useSlots().ownerKey, ownerKey);

/** The owner key of the chat that takes new citations, or null when it cannot take them. */
export const useCitationOwnerKey = (): string | null => useSlotValue(useSlots().ownerKey);

/**
 * Reads the owner key of the chat that takes new citations when it runs, for an action that does
 * not render with the key.
 */
export const useReadCitationOwnerKey = (): (() => string | null) => useSlots().ownerKey.read;

/** Publishes the citation actions of the transcript while it is mounted. */
export const usePublishTranscriptCitations = (actions: TranscriptCitations): void =>
  usePublishToSlot(useSlots().transcript, actions);

/** The citation actions of the transcript of the session screen, or null when none shows. */
export const usePublishedTranscriptCitations = (): TranscriptCitations | null =>
  useSlotValue(useSlots().transcript);
