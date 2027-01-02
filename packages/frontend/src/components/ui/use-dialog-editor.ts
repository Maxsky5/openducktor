import { useCallback, useState } from "react";
import { useDialogPresence } from "@/components/ui/dialog";

/** The value of a dialog that stays mounted until its close animation ends. */
export function useDialogEditor<T>() {
  const [editor, setEditor] = useState<{ value: T; open: boolean; key: number }>();
  const mounted = useDialogPresence(editor?.open ?? false);
  // Reopening during the close animation must start with a fresh draft.
  const show = useCallback(
    (value: T) => setEditor((current) => ({ value, open: true, key: (current?.key ?? 0) + 1 })),
    [],
  );
  const close = useCallback(
    () => setEditor((current) => current && { ...current, open: false }),
    [],
  );
  return { editor: mounted ? editor : undefined, show, close };
}
