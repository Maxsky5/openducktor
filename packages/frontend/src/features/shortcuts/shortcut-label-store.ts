import type { AppPlatform, ShortcutActionId, ShortcutCombination } from "@openducktor/contracts";
import {
  ariaKeyShortcut,
  shortcutKeyParts,
  shortcutLabel,
} from "@openducktor/frontend-core/shortcuts/key-labels";
import { createStore } from "zustand/vanilla";

export type ShortcutControlLabel = {
  label: string;
  keys: readonly string[];
  aria: string;
  owner: string | null | undefined;
};

export const shortcutControlLabel = (
  combination: ShortcutCombination,
  platform: AppPlatform,
  owner: string | null | undefined,
): ShortcutControlLabel => ({
  label: shortcutLabel(combination, platform),
  keys: shortcutKeyParts(combination, platform),
  aria: ariaKeyShortcut(combination, platform),
  owner,
});

/** An undefined owner is inactive; null is app-wide; a key identifies the local owner. */
export const createShortcutLabelStore = () => {
  const store = createStore<ReadonlyMap<ShortcutActionId, ShortcutControlLabel>>(() => new Map());
  return {
    getSnapshot: store.getState,
    subscribe: store.subscribe,
    /**
     * Publishes the labels. Unchanged entries keep their previous object, so a consumer of one id
     * renders only when that id changes; listeners run only when something changed.
     */
    replace(next: ReadonlyMap<ShortcutActionId, ShortcutControlLabel>) {
      const labels = store.getState();
      let changed = labels.size !== next.size;
      const shared = new Map<ShortcutActionId, ShortcutControlLabel>();
      for (const [id, value] of next) {
        const previous = labels.get(id);
        const same = previous?.label === value.label && previous.owner === value.owner;
        shared.set(id, same ? previous : value);
        if (!same) changed = true;
      }
      if (changed) store.setState(shared, true);
    },
  };
};
