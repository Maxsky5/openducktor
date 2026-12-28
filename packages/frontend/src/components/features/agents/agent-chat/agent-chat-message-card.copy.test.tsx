import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { replaceNavigatorClipboard } from "@/test-utils/mock-clipboard";
import { withMockedToast } from "@/test-utils/mock-toast";
import { createMessageCardElement } from "./agent-chat-message-card-test-harness";

const writeClipboardMock = mock(async (_value: string) => {});
let restoreClipboard: (() => void) | null = null;

describe("AgentChatMessageCard assistant copy", () => {
  beforeEach(() => {
    writeClipboardMock.mockClear();
    writeClipboardMock.mockImplementation(async () => {});
    restoreClipboard = replaceNavigatorClipboard(writeClipboardMock);
  });

  afterEach(() => {
    restoreClipboard?.();
    restoreClipboard = null;
  });

  test("copies the raw assistant markdown and shows the shared success preview", async () => {
    await withMockedToast(async ({ toastSuccessMock }) => {
      const markdown = "12345678901234567890123456789012345678901234567890tail";
      const rendered = render(
        createMessageCardElement({
          message: {
            id: "assistant-copy-success",
            role: "assistant",
            content: markdown,
            timestamp: "2026-02-22T10:24:45.000Z",
            meta: {
              kind: "assistant",
              agentRole: "planner",
            },
          },
        }),
      );

      try {
        fireEvent.click(rendered.getByTestId("copy-assistant-message-content"));

        await waitFor(() => {
          expect(writeClipboardMock).toHaveBeenCalledWith(markdown);
          expect(toastSuccessMock).toHaveBeenCalledWith("Copied!", {
            description: "12345678901234567890123456789012345678901234567890...",
          });
        });
      } finally {
        rendered.unmount();
      }
    });
  });

  test("shows the copied-state icon after a successful copy", async () => {
    await withMockedToast(async () => {
      const rendered = render(
        createMessageCardElement({
          message: {
            id: "assistant-copy-reset",
            role: "assistant",
            content: "# Summary",
            timestamp: "2026-02-22T10:24:50.000Z",
            meta: {
              kind: "assistant",
              agentRole: "planner",
              isFinal: true,
            },
          },
        }),
      );

      try {
        const button = rendered.getByTestId("copy-assistant-message-content");
        expect(button.querySelector(".lucide-copy")).not.toBeNull();

        fireEvent.click(button);

        await waitFor(() => {
          expect(button.querySelector(".lucide-check")).not.toBeNull();
        });
      } finally {
        rendered.unmount();
      }
    });
  });
});
