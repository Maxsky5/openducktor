import { describe, expect, mock, test } from "bun:test";
import type { LocalImageReadResult } from "@openducktor/contracts";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { resolveAgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat-runtime-presentation";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import {
  groupToolRuns,
  readToolRunClassifier,
} from "@openducktor/frontend-core/sessions/transcript/tool-runs";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { Activity } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MarkdownView } from "@/components/ui/markdown-view";
import { localImageQueryOptions } from "@/state/queries/local-images";
import { QueryProvider } from "@/test-utils/query-provider";
import { ChatFileLinkContext } from "./agent-chat-file-link-context";
import { AgentChatImageStrip } from "./agent-chat-image-strip";
import { RegularToolMessage } from "./agent-chat-regular-tool-message";
import { ToolRunGroup } from "./agent-chat-tool-run";
import { buildToolRunWindowRows, buildTurnItems } from "./agent-chat-tool-run-layout";

const PRESENTATION = resolveAgentChatRuntimePresentation({
  runtimeDefinitions: [],
  runtimeKind: "codex",
});

const toolMessage = (id: string, meta: Partial<ToolMeta>): AgentChatMessage => ({
  id,
  role: "tool",
  content: `Tool ${meta.tool ?? "read"}`,
  timestamp: "2026-12-13T20:00:00.000Z",
  meta: {
    kind: "tool",
    partId: `${id}-part`,
    callId: `${id}-call`,
    tool: "read",
    toolType: "read",
    status: "completed",
    ...meta,
  },
});

describe("AgentChatImageStrip and transcript image integration", () => {
  test("renders a folded ToolRunGroup image strip and opens the carousel lightbox at the clicked image", async () => {
    const openFile = mock((_href: string, _trigger: HTMLElement) => {});
    const localImageRead = mock(
      async ({ path }: { path: string }): Promise<LocalImageReadResult> => ({
        mediaType: "image/png",
        bytesBase64: path.includes("first") ? "AAAA" : "BBBB",
        width: 1200,
        height: 800,
      }),
    );
    const messages: AgentChatMessage[] = [
      toolMessage("m1", { tool: "view_image", input: { path: "screens/first.png" } }),
      toolMessage("m2", { tool: "Read", input: { file_path: "/repo/screens/second.png" } }),
      {
        id: "reply",
        role: "assistant",
        content: "Both look good.",
        timestamp: "2026-12-13T20:00:05.000Z",
      },
    ];
    const rows: AgentChatTranscriptRow[] = messages.map((message) => ({
      kind: "message",
      key: `row:${message.id}`,
      message,
    }));
    const classifier = readToolRunClassifier(PRESENTATION.presentToolCall);
    const windowRows = buildToolRunWindowRows(rows, groupToolRuns(rows, classifier));
    const items = buildTurnItems(
      windowRows.rows,
      windowRows,
      { choices: new Map(), keptHidden: new Map() },
      { collapseFinishedToolCalls: true, toolGroupVisibleCalls: 3 },
    );
    const toolRun = items.find((item) => item.kind === "tool_run");
    if (!toolRun || toolRun.kind !== "tool_run") {
      throw new Error("Expected a folded tool run.");
    }
    expect(toolRun.folded).toBe(true);

    const view = render(
      <QueryProvider connection={createTestClientConnection({ client: { localImageRead } })}>
        <ChatFileLinkContext
          value={{
            runnerId: TEST_RUNNER_ID,
            openFile,
            openMenu: () => {},
            relativePathsAreWindows: false,
          }}
        >
          <ToolRunGroup
            item={toolRun}
            runtimePresentation={PRESENTATION}
            workingDirectory="/repo"
            runnerId={TEST_RUNNER_ID}
          />
        </ChatFileLinkContext>
      </QueryProvider>,
    );
    try {
      const strip = screen.getByRole("region", { name: "Tool run images" });
      const secondButton = await within(strip).findByRole("button", { name: "Open second.png" });
      expect(within(strip).getByRole("img", { name: "first.png" }).getAttribute("src")).toMatch(
        /^blob:/,
      );
      expect(localImageRead).toHaveBeenCalledTimes(2);

      fireEvent.click(secondButton);
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText("2 / 2")).toBeDefined();
      expect(within(dialog).getByRole("heading", { name: "second.png" })).toBeDefined();
      expect(dialog.textContent).toContain("1200 × 800");

      fireEvent.click(within(dialog).getByRole("button", { name: "Open file in workspace" }));
      expect(openFile).toHaveBeenCalledTimes(1);
      expect(openFile.mock.calls[0]?.[0]).toBe("/repo/screens/second.png");
    } finally {
      view.unmount();
    }
  });

  test("renders pending placeholder while an image read is running without calling localImageRead", () => {
    const localImageRead = mock(async () => ({
      mediaType: "image/png" as const,
      bytesBase64: "AAAA",
    }));
    const meta: ToolMeta = {
      kind: "tool",
      partId: "p-1",
      callId: "c-1",
      tool: "Read",
      toolType: "read",
      status: "running",
      input: { file_path: "/repo/live.png" },
    };

    const view = render(
      <QueryProvider connection={createTestClientConnection({ client: { localImageRead } })}>
        <RegularToolMessage
          meta={meta}
          messageId="m-1"
          messageContent=""
          messageTimestamp="2026-12-13T20:00:00.000Z"
          timeLabel="20:00"
          runnerId={TEST_RUNNER_ID}
          sessionWorkingDirectory="/repo"
          displayName="Read"
        />
      </QueryProvider>,
    );
    try {
      expect(screen.getByRole("status", { name: "Reading live.png" })).toBeDefined();
      expect(localImageRead).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  test("renders inline MCP resultContent images and explicit unavailable notices in RegularToolMessage", () => {
    const meta: ToolMeta = {
      kind: "tool",
      partId: "p-2",
      callId: "c-2",
      tool: "playwright_screenshot",
      toolType: "generic",
      status: "completed",
      resultContent: [
        {
          kind: "file",
          file: {
            name: "mcp-1.png",
            mime: "image/png",
            downloadUri: "data:image/png;base64,CCCC",
          },
        },
        {
          kind: "file",
          file: {
            name: "huge.png",
            mime: "image/png",
            unavailableReason: "Image exceeds the 10 MiB display limit.",
          },
        },
      ],
    };

    const view = render(
      <QueryProvider connection={createTestClientConnection()}>
        <RegularToolMessage
          meta={meta}
          messageId="m-2"
          messageContent=""
          messageTimestamp="2026-12-13T20:00:00.000Z"
          timeLabel="20:00"
          runnerId={TEST_RUNNER_ID}
          sessionWorkingDirectory="/repo"
          displayName="playwright_screenshot"
        />
      </QueryProvider>,
    );
    try {
      expect(screen.getByRole("img", { name: "mcp-1.png" }).getAttribute("src")).toBe(
        "data:image/png;base64,CCCC",
      );
      expect(screen.getByRole("alert").textContent).toContain(
        "Image exceeds the 10 MiB display limit.",
      );
    } finally {
      view.unmount();
    }
  });

  test("opens a gallery lightbox when clicking an image inside MarkdownView", async () => {
    const view = render(
      <MarkdownView
        markdown={
          "![Before](https://example.invalid/before.png)\n\n![After](https://example.invalid/after.png)"
        }
        streaming={false}
        variant="document"
        lightweight={false}
      />,
    );
    try {
      const afterImage = await screen.findByAltText("After");
      fireEvent.click(afterImage);
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText("2 / 2")).toBeDefined();
      expect(within(dialog).getByRole("heading", { name: "After" })).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("opens a gallery lightbox when clicking a portal-mounted local or repo-relative Markdown image", async () => {
    const localImageRead = mock(
      async ({ path }: { path: string }): Promise<LocalImageReadResult> => ({
        mediaType: "image/png",
        bytesBase64: path.includes("first") ? "AAAA" : "BBBB",
        width: 1200,
        height: 630,
      }),
    );
    const connection = createTestClientConnection({ client: { localImageRead } });
    const view = render(
      <QueryProvider connection={connection}>
        <MarkdownView
          markdown={
            "![First Local](/repo/first-local.png)\n\n![Second Relative](screens/second-relative.png)"
          }
          streaming={false}
          variant="document"
          lightweight={false}
          localImageContext={{ workingDirectory: "/repo", runnerId: TEST_RUNNER_ID }}
        />
      </QueryProvider>,
    );
    try {
      const secondImage = await screen.findByAltText("Second Relative");
      expect(secondImage.getAttribute("data-local-image-path")).toBe(
        "/repo/screens/second-relative.png",
      );
      fireEvent.click(secondImage);
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText("2 / 2")).toBeDefined();
      expect(within(dialog).getByRole("heading", { name: "Second Relative" })).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("paints pre-cached local images on first render without a loading skeleton", () => {
    const localImageRead = mock(async (): Promise<LocalImageReadResult> => ({
      mediaType: "image/png",
      bytesBase64: "AAAA",
    }));
    const connection = createTestClientConnection({ client: { localImageRead } });
    connection.queryClient.setQueryData(
      localImageQueryOptions(TEST_RUNNER_ID, "/repo/cached.png").queryKey,
      {
        mediaType: "image/png",
        bytesBase64: "EEEE",
        width: 640,
        height: 480,
      },
    );

    const view = render(
      <QueryProvider connection={connection}>
        <AgentChatImageStrip
          runnerId={TEST_RUNNER_ID}
          images={[
            {
              kind: "local_file",
              id: "cached-1",
              path: "/repo/cached.png",
              name: "cached.png",
              pending: false,
            },
          ]}
        />
      </QueryProvider>,
    );
    try {
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.getByRole("img", { name: "cached.png" }).getAttribute("src")).toMatch(/^blob:/);
      expect(localImageRead).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  test("keeps local images cached across Activity hidden and visible session switches without refetching", async () => {
    const localImageRead = mock(async (): Promise<LocalImageReadResult> => ({
      mediaType: "image/png",
      bytesBase64: "AAAA",
      width: 1200,
      height: 800,
    }));
    const connection = createTestClientConnection({ client: { localImageRead } });
    const images = [
      {
        kind: "local_file" as const,
        id: "switch-1",
        path: "/repo/switch.png",
        name: "switch.png",
        pending: false,
      },
    ];
    const renderStrip = (mode: "visible" | "hidden") => (
      <QueryProvider connection={connection}>
        <Activity mode={mode}>
          <AgentChatImageStrip runnerId={TEST_RUNNER_ID} images={images} />
        </Activity>
      </QueryProvider>
    );

    const view = render(renderStrip("visible"));
    try {
      const initialImg = await screen.findByRole("img", { name: "switch.png" });
      const initialSrc = initialImg.getAttribute("src");
      expect(initialSrc).toMatch(/^blob:/);
      expect(localImageRead).toHaveBeenCalledTimes(1);

      await act(async () => {
        view.rerender(renderStrip("hidden"));
      });
      await act(async () => {
        view.rerender(renderStrip("visible"));
      });

      expect(screen.queryByRole("status")).toBeNull();
      const restoredImg = screen.getByRole("img", { name: "switch.png" });
      expect(restoredImg).toBe(initialImg);
      expect(restoredImg.getAttribute("src")).toBe(initialSrc);
      expect(localImageRead).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  test("keeps an open lightbox, active slide, and zoom intact as a pending sibling completes and loads", async () => {
    let resolveFirst: ((result: LocalImageReadResult) => void) | null = null;
    const localImageRead = mock(
      () =>
        new Promise<LocalImageReadResult>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    const connection = createTestClientConnection({ client: { localImageRead } });
    const readyTile = {
      kind: "data_uri" as const,
      id: "tile-2",
      uri: "data:image/png;base64,BBBB",
      name: "Image 1",
      mediaType: "image/png",
    };

    const view = render(
      <QueryProvider connection={connection}>
        <AgentChatImageStrip
          runnerId={TEST_RUNNER_ID}
          images={[
            {
              kind: "local_file",
              id: "tile-1",
              path: "/repo/slow.png",
              name: "slow.png",
              pending: true,
            },
            readyTile,
          ]}
        />
      </QueryProvider>,
    );
    try {
      expect(screen.getByRole("status", { name: "Reading slow.png" })).toBeDefined();
      fireEvent.click(screen.getByRole("button", { name: "Open Image 1" }));

      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByRole("heading", { name: "Image 1" })).toBeDefined();
      expect(
        within(dialog).getByRole("link", { name: "Download media" }).getAttribute("download"),
      ).toBe("Image-1.png");
      fireEvent.click(within(dialog).getByRole("button", { name: "Zoom in" }));
      expect(within(dialog).getByRole("button", { name: "Reset zoom" }).textContent).toBe("125%");

      // Transitioning the sibling from pending to readable must not unmount the open lightbox.
      view.rerender(
        <QueryProvider connection={connection}>
          <AgentChatImageStrip
            runnerId={TEST_RUNNER_ID}
            images={[
              {
                kind: "local_file",
                id: "tile-1",
                path: "/repo/slow.png",
                name: "slow.png",
                pending: false,
              },
              readyTile,
            ]}
          />
        </QueryProvider>,
      );
      expect(screen.getByRole("status", { name: "Loading slow.png", hidden: true })).toBeDefined();
      expect(localImageRead).toHaveBeenCalledTimes(1);
      expect(within(dialog).getByRole("button", { name: "Reset zoom" }).textContent).toBe("125%");

      await act(async () => {
        resolveFirst?.({
          mediaType: "image/png",
          bytesBase64: "AAAA",
          width: 800,
          height: 600,
        });
      });

      expect(await within(dialog).findByText("2 / 2")).toBeDefined();
      expect(within(dialog).getByRole("heading", { name: "Image 1" })).toBeDefined();
      expect(within(dialog).getByRole("button", { name: "Reset zoom" }).textContent).toBe("125%");
    } finally {
      view.unmount();
    }
  });
});
