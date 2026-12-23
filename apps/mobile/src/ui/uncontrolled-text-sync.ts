/**
 * Tracks text emitted natively by an uncontrolled `TextInput` so external prop updates
 * (for example Revert, image insertion, or async document loads) resync the native input while
 * normal typing never echoes back through Fabric and triggers native layout/selection resets.
 */
export type UncontrolledTextSyncState = {
  prevProp: string;
  lastNative: string;
  emitted: string[];
};

const MAX_PENDING_EMITTED = 32;

export const createUncontrolledTextSync = (initialValue: string): UncontrolledTextSyncState => ({
  prevProp: initialValue,
  lastNative: initialValue,
  emitted: [],
});

export const recordNativeTextChange = (state: UncontrolledTextSyncState, text: string): void => {
  state.lastNative = text;
  // A round-trip edit that returns to `prevProp` before React commits (for example typing and
  // deleting a character in one batch) causes React to bail out, so earlier echoes are obsolete.
  if (text === state.prevProp) {
    state.emitted.length = 0;
    return;
  }
  state.emitted.push(text);
  if (state.emitted.length > MAX_PENDING_EMITTED) {
    state.emitted.splice(0, state.emitted.length - MAX_PENDING_EMITTED);
  }
};

/**
 * Reconciles an incoming `value` prop with locally emitted native edits.
 * Returns `true` only when `value` came from outside the native input.
 */
export const isExternalTextUpdate = (state: UncontrolledTextSyncState, value: string): boolean => {
  if (value === state.prevProp) {
    if (state.lastNative === value) {
      state.emitted.length = 0;
    }
    return false;
  }
  state.prevProp = value;
  // Match the latest occurrence so repeated batched edits (e.g. "a" -> "ab" -> "a") drop every
  // superseded intermediate value and cannot swallow a later external Revert to "ab".
  const matchIndex = state.emitted.lastIndexOf(value);
  if (matchIndex !== -1) {
    state.emitted.splice(0, matchIndex + 1);
    return false;
  }
  state.emitted.length = 0;
  state.lastNative = value;
  return true;
};

/**
 * Drops queued native echoes once the prop matches the latest native text (for example on blur).
 * Returns `true` when native text and the committed prop are in sync.
 */
export const clearSyncedEmitted = (state: UncontrolledTextSyncState): boolean => {
  if (state.lastNative !== state.prevProp) return false;
  state.emitted.length = 0;
  return true;
};
