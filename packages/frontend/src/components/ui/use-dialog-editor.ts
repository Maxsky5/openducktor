import { useState } from "react";
import { useDialogPresence } from "@/components/ui/dialog";

/** The value of a dialog that stays mounted until its close animation ends. */
export function useDialogEditor<T>() {
  const [editor, setEditor] = useState<{ value: T; open: boolean; key: number }>();
  const mounted = useDialogPresence(editor?.open ?? false);
  return {
    editor: mounted ? editor : undefined,
    // Reopening during the close animation must start with a fresh draft.
    show: (value: T) =>
      setEditor((current) => ({ value, open: true, key: (current?.key ?? 0) + 1 })),
    close: () => setEditor((current) => current && { ...current, open: false }),
  };
}
