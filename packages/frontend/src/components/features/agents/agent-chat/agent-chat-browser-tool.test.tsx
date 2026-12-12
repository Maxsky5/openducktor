import { describe, expect, mock, test } from "bun:test";
import type { LocalImageReadResult } from "@openducktor/contracts";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { QueryProvider } from "@/test-utils/query-provider";
import { BrowserToolMessage } from "./agent-chat-browser-tool";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const screenshotCall: ToolMeta = {
  kind: "tool",
  partId: "part-1",
  callId: "call-1",
  tool: "odt_browser_screenshot",
  toolType: "workflow",
  status: "completed",
  input: { tabId: "6f1c2a8e-3b4d-4e5f-9a6b-7c8d9e0f1a2b" },
  output: "Screenshot of the visible page. Saved to file:///tmp/shot.png.",
};

const renderCall = (localImageRead: () => Promise<LocalImageReadResult>) =>
  render(
    <QueryProvider connection={createTestClientConnection({ client: { localImageRead } })}>
      <BrowserToolMessage
        runnerId={TEST_RUNNER_ID}
        meta={screenshotCall}
        action="screenshot"
        messageTimestamp="2026-10-21T20:00:00.000Z"
        timeLabel="20:00"
      />
    </QueryProvider>,
  );

describe("BrowserToolMessage", () => {
  test("loads the saved screenshot from the host only when the user opens it", async () => {
    const localImageRead = mock(async () => ({
      mediaType: "image/png" as const,
      bytesBase64: "iVBORw0KGgo=",
    }));
    const view = renderCall(localImageRead);
    try {
      expect(localImageRead).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "Screenshot" }));

      const image = await screen.findByAltText("Browser screenshot 1");
      expect(localImageRead).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        path: "/tmp/shot.png",
      });
      expect(image.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    } finally {
      view.unmount();
    }
  });

  test("says why a saved screenshot could not load", async () => {
    const view = renderCall(async () => {
      throw new Error("/tmp/shot.png does not exist.");
    });
    try {
      fireEvent.click(screen.getByRole("button", { name: "Screenshot" }));

      expect((await screen.findByRole("alert")).textContent).toBe(
        "Screenshot could not be loaded: /tmp/shot.png does not exist.",
      );
    } finally {
      view.unmount();
    }
  });

  test("shows the error message of a failed call and keeps its Error box closed", () => {
    const { output: _output, ...failedCall } = screenshotCall;
    const envelope = JSON.stringify({
      ok: false,
      error: { code: "ODT_TOOL_EXECUTION_ERROR", message: "The tab is closed. Open a new tab." },
    });
    const view = render(
      <QueryProvider connection={createTestClientConnection()}>
        <BrowserToolMessage
          runnerId={TEST_RUNNER_ID}
          meta={{ ...failedCall, status: "error", error: envelope }}
          action="screenshot"
          messageTimestamp="2026-10-21T20:00:00.000Z"
          timeLabel="20:00"
        />
      </QueryProvider>,
    );
    try {
      expect(screen.getByText("The tab is closed. Open a new tab.")).toBeTruthy();
      expect(view.container.textContent).not.toContain("ODT_TOOL_EXECUTION_ERROR");
      const details = view.container.querySelector("details");
      if (!details) throw new Error("Expected the details of the call.");
      act(() => {
        details.open = true;
        fireEvent(details, new Event("toggle"));
      });
      const error = screen.getByText("Error").closest("details");
      expect(error?.open).toBe(false);
      expect(error?.querySelector("pre")?.textContent).toBe(
        JSON.stringify(JSON.parse(envelope), null, 2),
      );
    } finally {
      view.unmount();
    }
  });
});
