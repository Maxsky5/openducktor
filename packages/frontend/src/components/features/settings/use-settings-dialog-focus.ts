import { useRef } from "react";

/** Settings dialogs can open from several buttons or a menu that closes immediately. */
export function useSettingsDialogFocus() {
  const trigger = useRef<HTMLButtonElement>(null);
  const onCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    // A follow-up dialog may already own the focus.
    if (document.activeElement === document.body) trigger.current?.focus({ preventScroll: true });
  };
  return { trigger, onCloseAutoFocus };
}
