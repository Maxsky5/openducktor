/** Longer than the time between two letters of a slow typist. */
const TYPING_PAUSE_MS = 500;

/**
 * Resolves when the user typed nothing for a short time, or at once without a recent edit. Android
 * restarts its input method when the text field changes, and drops the letters of that moment.
 */
export const whenTypingPauses = async (lastTypedAt: {
  readonly current: number | null;
}): Promise<void> => {
  const remaining =
    lastTypedAt.current === null ? 0 : lastTypedAt.current + TYPING_PAUSE_MS - Date.now();
  if (remaining <= 0) return;
  await new Promise<void>((resolve) => setTimeout(resolve, remaining));
  return whenTypingPauses(lastTypedAt);
};
