import { describe, expect, test } from "bun:test";
import { act, render, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { Toaster } from "./sonner";

describe("Toaster", () => {
  test("marks each toast box as a page occluder", async () => {
    const view = render(<Toaster />);
    let id: string | number | undefined;
    try {
      act(() => {
        id = toast("Saved");
      });
      const element = await waitFor(() => {
        const found = document.querySelector("[data-sonner-toast]");
        if (!(found instanceof HTMLElement)) throw new Error("The toast is missing.");
        return found;
      });
      await waitFor(() => expect(element.getAttribute("data-page-occluder")).toBe(""));
    } finally {
      if (id !== undefined) act(() => toast.dismiss(id));
      view.unmount();
    }
  });
});
