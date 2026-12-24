import { useEffect } from "react";
import { create } from "zustand";

/**
 * The dismissed text of each failed read, in app memory. `useDismissibleNotice` has the same rule
 * for one mounted view. This store shares a dismissal between views and keeps it after an unmount.
 */
export const useReadFailureDismissalStore = create<{
  texts: Readonly<Record<string, string | undefined>>;
  setDismissed: (id: string, text: string | undefined) => void;
}>()((set) => ({
  texts: {},
  setDismissed: (id, text) => set(({ texts }) => ({ texts: { ...texts, [id]: text } })),
}));

/** Names a read in its owner, such as one Git context or one workspace. */
export const readFailureId = (scope: string, read: string): string => JSON.stringify([scope, read]);

/** True while the user keeps the failure of this read closed. */
export const useIsReadFailureDismissed = (scope: string, read: string): boolean =>
  useReadFailureDismissalStore((store) => store.texts[readFailureId(scope, read)] !== undefined);

/** The read of the Git provider state. Its owner is the workspace. */
export const GIT_PROVIDER_READ = "git-provider";

/**
 * Ends the dismissal of a read when its failure ends or its text changes, so the next failure
 * shows. Call it where the state of the read is always known, also while no notice shows it.
 */
export function useEndReadFailureDismissal({
  scope,
  read,
  text,
  isReading,
}: {
  scope: string;
  read: string;
  /** The text that the notice shows, or null without a failure. */
  text: string | null;
  /** True while a read without a result runs. Its failure is cleared, but it is not over yet. */
  isReading: boolean;
}): void {
  const id = readFailureId(scope, read);
  const dismissedText = useReadFailureDismissalStore((store) => store.texts[id]);
  const setDismissed = useReadFailureDismissalStore((store) => store.setDismissed);
  const isEnded = text === null ? !isReading : text !== dismissedText;
  useEffect(() => {
    if (dismissedText !== undefined && isEnded) setDismissed(id, undefined);
  }, [dismissedText, id, isEnded, setDismissed]);
}
