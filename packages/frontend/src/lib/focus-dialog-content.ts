/**
 * Radix focuses the first control of a dialog. When that control is a copy control, its tooltip opens.
 * The dialog focuses its own content instead. Tab still reaches the copy control.
 */
export const focusDialogContent = (event: Event): void => {
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
};
