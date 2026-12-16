import { describe, expect, test } from "bun:test";
import { act, fireEvent, render, within } from "@testing-library/react";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { ComputerUseToolMessage } from "./agent-chat-computer-use";

const toolMeta = (overrides: Partial<ToolMeta>): ToolMeta => ({
  kind: "tool",
  partId: "part-1",
  callId: "call-1",
  tool: "cua_repl.js",
  toolType: "computer_use",
  status: "completed",
  ...overrides,
});

const baseProps = {
  messageTimestamp: "2026-09-11T12:00:00.000Z",
  timeLabel: "12:00",
};

const toggle = (element: HTMLDetailsElement, open: boolean) => {
  act(() => {
    element.open = open;
    fireEvent(element, new Event("toggle"));
  });
};

describe("ComputerUseToolMessage", () => {
  test("shows the label, action title, duration, and time in the collapsed summary", () => {
    const view = render(
      <ComputerUseToolMessage
        {...baseProps}
        meta={toolMeta({
          computerUse: {
            action: "Inspect the task plan editor",
            code: "await tab.click()",
          },
          output: "done",
          startedAtMs: 1_000,
          endedAtMs: 2_500,
        })}
      />,
    );
    try {
      expect(view.getByText("Computer Use")).toBeDefined();
      expect(view.getByText("Inspect the task plan editor")).toBeDefined();
      expect(view.getByText("1.5s")).toBeDefined();
      expect(view.getByText("12:00")).toBeDefined();
      expect(view.container.querySelector(".lucide-mouse-pointer-click")).not.toBeNull();
      expect(view.container.querySelector("pre")).toBeNull();
      expect(view.container.querySelector("img")).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("shows the error line under the row and the full error in a closed Error box", () => {
    const manual = "Script error: boom\n\nComputer Use API manual line 1\nline 2";
    const view = render(
      <ComputerUseToolMessage
        {...baseProps}
        meta={toolMeta({
          status: "error",
          error: manual,
          computerUse: { action: "Click the button" },
        })}
      />,
    );
    try {
      expect(view.getByText("Click the button")).toBeDefined();
      expect(
        view.getByText("Script error: boom Computer Use API manual line 1 line 2"),
      ).toBeDefined();
      const details = view.container.querySelector("details");
      if (!details) throw new Error("Expected computer use details.");
      expect(details.open).toBe(false);
      toggle(details, true);
      const errorBox = view.getByText("Error").closest("details");
      expect(errorBox?.open).toBe(false);
      expect(errorBox?.querySelector("pre")?.textContent).toBe(manual);
    } finally {
      view.unmount();
    }
  });

  test("shows only the start of an oversized failure under the row", () => {
    const manual = `Computer Use API manual ${"step ".repeat(100_000)}`;
    const view = render(
      <ComputerUseToolMessage
        {...baseProps}
        meta={toolMeta({
          status: "error",
          error: manual,
          computerUse: { action: "Click the button" },
        })}
      />,
    );
    try {
      const details = view.container.querySelector("details");
      if (!details) throw new Error("Expected computer use details.");
      expect(details.open).toBe(false);
      const collapsedText = view.container.textContent ?? "";
      expect(collapsedText).toContain("Computer Use API manual step");
      expect(collapsedText.length).toBeLessThan(1_000);
      toggle(details, true);
      const errorBox = view.getByText("Error").closest("details");
      expect(errorBox?.querySelector("pre")?.textContent).toBe(manual);
    } finally {
      view.unmount();
    }
  });

  test("marks a failed call with the destructive surface and its error line", () => {
    const view = render(
      <ComputerUseToolMessage {...baseProps} meta={toolMeta({ status: "error", error: "boom" })} />,
    );
    try {
      const card = view.container.firstElementChild;
      expect(card?.className).toContain("border-destructive-border");
      expect(view.getByText("boom")).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("shows an expansion cue only while the call has details", () => {
    const view = render(
      <ComputerUseToolMessage
        {...baseProps}
        meta={toolMeta({ computerUse: { action: "Click", code: "1 + 1" } })}
      />,
    );
    try {
      const summary = view.container.querySelector("summary");
      if (!summary) throw new Error("Expected computer use summary.");
      const chevron = summary.querySelector(".lucide-chevron-down");
      expect(chevron).not.toBeNull();
      expect(chevron?.getAttribute("class")).not.toContain("rotate-180");
      const details = view.container.querySelector("details");
      if (!details) throw new Error("Expected computer use details.");
      toggle(details, true);
      expect(chevron?.getAttribute("class")).toContain("rotate-180");
      view.rerender(
        <ComputerUseToolMessage
          {...baseProps}
          meta={toolMeta({ computerUse: { action: "Click" } })}
        />,
      );
      expect(view.container.querySelector("summary")).toBeNull();
      expect(view.container.querySelector(".lucide-chevron-down")).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("renders JavaScript code and output without the raw input object", () => {
    const code = "await tab.click('#submit')";
    const view = render(
      <ComputerUseToolMessage
        {...baseProps}
        meta={toolMeta({
          input: { code, title: "Submit the form" },
          output: "clicked",
          computerUse: { action: "Submit the form", code },
        })}
      />,
    );
    try {
      const details = view.container.querySelector("details");
      if (!details) throw new Error("Expected computer use details.");
      toggle(details, true);
      expect(view.getByText("JavaScript")).toBeDefined();
      expect(view.getByText(code)).toBeDefined();
      expect(view.getByText("Output")).toBeDefined();
      expect(view.getByText("clicked")).toBeDefined();
      expect(view.container.textContent).not.toContain('"title"');
    } finally {
      view.unmount();
    }
  });

  test("keeps the code, error, and output closed in the open card of a failed call", () => {
    const code = "await tab.click('#submit')";
    const view = render(
      <ComputerUseToolMessage
        {...baseProps}
        meta={toolMeta({
          status: "error",
          error: "The page closed.",
          output: "clicked",
          computerUse: { action: "Submit the form", code },
        })}
      />,
    );
    try {
      const [card, ...sections] = Array.from(view.container.querySelectorAll("details"));
      if (!card) throw new Error("Expected computer use details.");
      toggle(card, true);
      const openState = Object.fromEntries(
        Array.from(card.querySelectorAll("details")).map((section) => [
          section.querySelector("summary")?.textContent,
          section.open,
        ]),
      );
      expect(sections).toEqual([]);
      expect(openState).toEqual({ JavaScript: false, Error: false, Output: false });
      expect(view.getByText("The page closed.", { selector: "p" })).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("hides the JavaScript section for js_reset calls", () => {
    const view = render(
      <ComputerUseToolMessage
        {...baseProps}
        meta={toolMeta({
          tool: "cua_repl.js_reset",
          output: "setup complete",
          computerUse: { action: "Reset computer session" },
        })}
      />,
    );
    try {
      expect(view.getByText("Reset computer session")).toBeDefined();
      const details = view.container.querySelector("details");
      if (!details) throw new Error("Expected computer use details.");
      toggle(details, true);
      expect(view.queryByText("JavaScript")).toBeNull();
      expect(view.getByText("setup complete")).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("shows inline screenshots and opens the carousel preview in order", async () => {
    const view = render(
      <ComputerUseToolMessage
        {...baseProps}
        meta={toolMeta({
          computerUse: {
            action: "Capture the page",
            images: [
              { mimeType: "image/png", dataBase64: "AAAA" },
              { mimeType: "image/jpeg", dataBase64: "BBBB" },
            ],
          },
        })}
      />,
    );
    try {
      const stripImages = view.container.querySelectorAll("img");
      expect(stripImages).toHaveLength(2);
      expect(stripImages[0]?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
      expect(stripImages[1]?.getAttribute("src")).toBe("data:image/jpeg;base64,BBBB");
      expect(view.queryByRole("dialog")).toBeNull();
      fireEvent.click(view.getByRole("button", { name: "Screenshots (2)" }));
      const dialog = await view.findByRole("dialog");
      expect(within(dialog).getByText("1 / 2")).toBeDefined();
      expect(
        within(dialog).getByRole("img", { name: "Computer Use screenshot 1" }).getAttribute("src"),
      ).toBe("data:image/png;base64,AAAA");
      fireEvent.click(within(dialog).getByRole("button", { name: "Next image" }));
      expect(within(dialog).getByText("2 / 2")).toBeDefined();
      expect(
        within(dialog).getByRole("img", { name: "Computer Use screenshot 2" }).getAttribute("src"),
      ).toBe("data:image/jpeg;base64,BBBB");
    } finally {
      view.unmount();
    }
  });

  test("shows a single screenshot chip and replaces an unavailable image in the dialog", async () => {
    const view = render(
      <ComputerUseToolMessage
        {...baseProps}
        meta={toolMeta({
          computerUse: {
            action: "Capture the page",
            images: [{ mimeType: "image/png", dataBase64: "AAAA" }],
          },
        })}
      />,
    );
    try {
      fireEvent.click(view.getByRole("button", { name: "Screenshot" }));
      const dialog = await view.findByRole("dialog");
      const image = within(dialog).getByRole("img", { name: "Computer Use screenshot 1" });
      fireEvent.error(image);
      expect(within(dialog).getByText("Screenshot 1 is unavailable.")).toBeDefined();
      expect(within(dialog).queryByRole("img")).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("renders no details disclosure without expandable content", () => {
    const view = render(
      <ComputerUseToolMessage
        {...baseProps}
        meta={toolMeta({ computerUse: { action: "Click" } })}
      />,
    );
    try {
      expect(view.container.querySelector("details")).toBeNull();
    } finally {
      view.unmount();
    }
  });
});
