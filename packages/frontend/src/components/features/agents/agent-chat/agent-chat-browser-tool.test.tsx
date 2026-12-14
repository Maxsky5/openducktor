import { describe, expect, mock, test } from "bun:test";
import type { LocalImageReadResult } from "@openducktor/contracts";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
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
  test("renders the saved screenshot inline eagerly and opens the lightbox on click", async () => {
    const localImageRead = mock(async () => ({
      mediaType: "image/png" as const,
      bytesBase64: "iVBORw0KGgo=",
      width: 1280,
      height: 720,
    }));
    const view = renderCall(localImageRead);
    try {
      const thumbnail = await screen.findByAltText("Browser screenshot 1");
      expect(localImageRead).toHaveBeenCalledTimes(1);
      expect(localImageRead).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        path: "/tmp/shot.png",
      });
      expect(thumbnail.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");

      fireEvent.click(screen.getByRole("button", { name: "Open Browser screenshot 1" }));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByRole("img", { name: "Browser screenshot 1" })).toBeDefined();
      expect(
        within(dialog).getByRole("link", { name: "Download media" }).getAttribute("download"),
      ).toBe("shot.png");
      expect(dialog.textContent).toContain("1280 × 720");
    } finally {
      view.unmount();
    }
  });

  test("disables the Screenshot pill while loading so clicking early never pops open the lightbox later", async () => {
    let resolveImage: ((result: LocalImageReadResult) => void) | null = null;
    const view = renderCall(
      () =>
        new Promise<LocalImageReadResult>((resolve) => {
          resolveImage = resolve;
        }),
    );
    try {
      const pill = screen.getByRole("button", { name: "Screenshot" });
      expect(pill.hasAttribute("disabled")).toBe(true);
      fireEvent.click(pill);

      await act(async () => {
        resolveImage?.({
          mediaType: "image/png",
          bytesBase64: "iVBORw0KGgo=",
          width: 1280,
          height: 720,
        });
      });

      await screen.findByAltText("Browser screenshot 1");
      expect(pill.hasAttribute("disabled")).toBe(false);
      expect(screen.queryByRole("dialog")).toBeNull();

      fireEvent.click(pill);
      expect(await screen.findByRole("dialog")).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("says why a saved screenshot could not load", async () => {
    const view = renderCall(async () => {
      throw new Error("/tmp/shot.png does not exist.");
    });
    try {
      expect((await screen.findByRole("alert")).textContent).toBe(
        "Screenshot could not be loaded: /tmp/shot.png does not exist.",
      );
    } finally {
      view.unmount();
    }
  });

  test("keeps loaded screenshots visible alongside failed tiles on partial failure", async () => {
    let resolveGood: ((result: LocalImageReadResult) => void) | null = null;
    const localImageRead = mock(({ path }: { path: string }) => {
      if (path === "/tmp/missing.png") {
        return Promise.reject(new Error("/tmp/missing.png does not exist."));
      }
      return new Promise<LocalImageReadResult>((resolve) => {
        resolveGood = resolve;
      });
    });

    const view = render(
      <QueryProvider connection={createTestClientConnection({ client: { localImageRead } })}>
        <BrowserToolMessage
          runnerId={TEST_RUNNER_ID}
          meta={{
            ...screenshotCall,
            output: "Saved to file:///tmp/missing.png. Saved to file:///tmp/good.png.",
          }}
          action="screenshot"
          messageTimestamp="2026-10-21T20:00:00.000Z"
          timeLabel="20:00"
        />
      </QueryProvider>,
    );
    try {
      const strip = screen.getByRole("region", { name: "Browser screenshots" });
      expect((await within(strip).findByRole("alert")).textContent).toContain(
        "/tmp/missing.png does not exist.",
      );
      expect(
        within(strip).getByRole("status", { name: "Loading Browser screenshot 2" }),
      ).toBeDefined();

      await act(async () => {
        resolveGood?.({
          mediaType: "image/png",
          bytesBase64: "iVBORw0KGgo=",
          width: 1024,
          height: 768,
        });
      });

      const loaded = await within(strip).findByAltText("Browser screenshot 2");
      expect(loaded.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
      expect(within(strip).getByRole("alert").textContent).toContain(
        "/tmp/missing.png does not exist.",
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
