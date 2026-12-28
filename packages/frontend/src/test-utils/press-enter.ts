import { fireEvent } from "@testing-library/react";

/** Presses Enter as a browser does: happy-dom does not turn the key into a click or a submit. */
export const pressEnter = (element: HTMLElement): void => {
  element.focus();
  const defaultAllowed = fireEvent.keyDown(element, { key: "Enter", code: "Enter" });
  if (defaultAllowed) {
    if (element.tagName === "BUTTON") {
      fireEvent.click(element);
    } else {
      const form = element.closest<HTMLFormElement>("form");
      if (!form) {
        throw new Error("Expected the dialog field to belong to a form.");
      }
      fireEvent.submit(form);
    }
  }
};
