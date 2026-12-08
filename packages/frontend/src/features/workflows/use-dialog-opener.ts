import { type RefObject, useRef } from "react";
import { returnFocusOnClose } from "@/components/ui/open-dialogs";

/**
 * The control that opened a dialog. It takes the focus back when the dialog closes. When that
 * control is gone but its command group stays, such as a row after its Publish button goes, the
 * menu button of the group takes the focus. A `data-command-group` element marks a group. When the
 * group is gone too, such as a deleted row, `fallback` takes the focus.
 */
export const useDialogOpener = (fallback?: RefObject<HTMLElement | null>) => {
  const opener = useRef<HTMLElement | null>(null);
  const group = useRef<HTMLElement | null>(null);
  return {
    remember: (element: HTMLElement | null): void => {
      opener.current = element;
      group.current = element?.closest<HTMLElement>("[data-command-group]") ?? null;
    },
    onCloseAutoFocus: returnFocusOnClose(() => {
      if (opener.current?.isConnected) return opener.current;
      const groupMenu = group.current?.isConnected
        ? group.current.querySelector<HTMLElement>('[aria-haspopup="menu"]')
        : null;
      return groupMenu ?? fallback?.current ?? null;
    }),
  };
};
