import { describe, expect, test } from "bun:test";
import type { ToolRunRow } from "../transcript/tool-runs";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import {
  browserToolScreenshotPaths,
  localImagePathOf,
  resolveLocalImageFilePath,
} from "./local-image-path";
import { extractToolCallImages, extractToolPartDataUris, readToolRunImages } from "./tool-images";

const makeToolMeta = (overrides: Partial<ToolMeta> = {}): ToolMeta => ({
  kind: "tool",
  partId: "part-1",
  callId: "call-1",
  tool: "Read",
  toolType: "read",
  status: "completed",
  ...overrides,
});

const makeRunRow = (key: string, meta: ToolMeta): ToolRunRow => ({
  kind: "message",
  key,
  message: {
    id: key,
    role: "tool",
    content: "",
    timestamp: "2026-12-13T10:00:00.000Z",
    meta,
  },
});

describe("local-image-path", () => {
  test.each([
    ["file:///tmp/shot%201.png", "/tmp/shot 1.png"],
    ["file:///C:/Users/dev/shot.png", "C:/Users/dev/shot.png"],
    ["/repo/screens/a.webp", "/repo/screens/a.webp"],
    ["C:\\repo\\a.jpg", "C:\\repo\\a.jpg"],
    ["https://example.com/a.png", null],
    ["//cdn.example.com/a.png", null],
    ["file:///%ZZbad.png", null],
  ])("localImagePathOf(%s)", (input, expected) => {
    expect(localImagePathOf(input)).toBe(expected);
  });

  test("resolves relative paths against the session working directory and rejects non-images", () => {
    expect(resolveLocalImageFilePath("screens/hero.png", "/repo")).toBe("/repo/screens/hero.png");
    expect(resolveLocalImageFilePath("./docs/flow.webp", "/repo/sub")).toBe(
      "/repo/sub/docs/flow.webp",
    );
    expect(resolveLocalImageFilePath("README.md", "/repo")).toBeNull();
    expect(resolveLocalImageFilePath("screens/hero.png", null)).toBeNull();
    expect(resolveLocalImageFilePath("https://example.com/a.png", "/repo")).toBeNull();
  });

  test("extracts distinct saved browser screenshot paths across runtime output formats", () => {
    const text = "Screenshot of the visible page in tab t1. Saved to file:///tmp/a%20b/shot.png.";
    const codexJsonText = JSON.stringify({ content: [{ type: "text", text }] });

    expect(
      browserToolScreenshotPaths(
        "Saved to file:///tmp/a.png. Saved to file:///tmp/b%202.png. Saved to file:///tmp/a.png.",
      ),
    ).toEqual(["/tmp/a.png", "/tmp/b 2.png"]);
    expect(browserToolScreenshotPaths(codexJsonText)).toEqual(["/tmp/a b/shot.png"]);
    expect(browserToolScreenshotPaths("Saved to file:///C:/Users/ada/shot.png.")).toEqual([
      "C:/Users/ada/shot.png",
    ]);
    expect(browserToolScreenshotPaths("Clicked e12 in tab t1.")).toEqual([]);
  });
});

describe("extractToolCallImages", () => {
  test("extracts image reads across runtimes and marks running reads pending", () => {
    const running = extractToolCallImages(
      makeToolMeta({
        callId: "c1",
        tool: "view_image",
        toolType: "read",
        status: "running",
        input: { path: "mockups/sidebar.png" },
      }),
      "/repo",
    );
    expect(running).toEqual([
      {
        kind: "local_file",
        id: "local:/repo/mockups/sidebar.png",
        path: "/repo/mockups/sidebar.png",
        name: "sidebar.png",
        revision: "c1:running",
        pending: true,
      },
    ]);

    const failed = extractToolCallImages(
      makeToolMeta({
        callId: "c2",
        status: "error",
        input: { file_path: "/repo/missing.png" },
      }),
      "/repo",
    );
    expect(failed).toEqual([]);
  });

  test("extracts browser screenshots, computer_use images, inline MCP images, and deferred compact-history images", () => {
    expect(
      extractToolCallImages(
        makeToolMeta({
          callId: "browser-1",
          tool: "odt_browser_screenshot",
          toolType: "workflow",
          output: "Screenshot of the page viewport. Saved to file:///tmp/page.png.",
          resultContent: [
            {
              kind: "file",
              file: { downloadUri: "data:image/png;base64,AAAA", mime: "image/png", name: "Dup" },
            },
          ],
        }),
      ),
    ).toEqual([
      {
        kind: "local_file",
        id: "local:/tmp/page.png",
        path: "/tmp/page.png",
        name: "page.png",
        revision: "browser-1:completed",
        pending: false,
      },
    ]);

    expect(
      extractToolCallImages(
        makeToolMeta({
          callId: "cua-1",
          tool: "cua_repl.click",
          toolType: "computer_use",
          computerUse: {
            action: "click",
            images: [{ mimeType: "image/png", dataBase64: "AAAA" }],
          },
        }),
      ),
    ).toEqual([
      {
        kind: "data_uri",
        id: "cua:cua-1:0",
        uri: "data:image/png;base64,AAAA",
        mediaType: "image/png",
        name: "Computer Use screenshot 1",
        unavailableLabel: "Screenshot 1 is unavailable.",
      },
    ]);

    const deferredMeta = makeToolMeta({
      partId: "part-mcp",
      callId: "mcp-1",
      tool: "playwright.screenshot",
      toolType: "generic",
      detailsOmitted: { output: true },
      resultContent: [
        { kind: "file", file: { mime: "image/png", name: "Viewport" } },
        { kind: "file", file: { mime: "image/svg+xml", name: "IgnoredSvg" } },
        {
          kind: "file",
          file: {
            mime: "image/png",
            name: "Huge",
            unavailableReason: "Image exceeds the 10 MB inline preview limit.",
          },
        },
      ],
    });
    expect(extractToolCallImages(deferredMeta)).toEqual([
      {
        kind: "deferred_tool_image",
        id: "deferred:mcp-1:0",
        callId: "mcp-1",
        meta: deferredMeta,
        imageIndex: 0,
        mediaType: "image/png",
        name: "Viewport",
      },
      {
        kind: "unavailable",
        id: "unavailable:mcp-1:1",
        name: "Huge",
        reason: "Image exceeds the 10 MB inline preview limit.",
      },
    ]);

    const hydratedMeta = makeToolMeta({
      ...deferredMeta,
      detailsOmitted: undefined,
      resultContent: [
        {
          kind: "file",
          file: {
            mime: "image/png",
            name: "Viewport",
            downloadUri: "data:image/png;base64,BBBB",
          },
        },
      ],
    });
    expect(extractToolPartDataUris(hydratedMeta.resultContent).get(0)).toBe(
      "data:image/png;base64,BBBB",
    );
  });

  test("ignores Saved to file:// markers on non-browser tools and keeps their inline resultContent images", () => {
    expect(
      extractToolCallImages(
        makeToolMeta({
          callId: "bash-1",
          tool: "bash",
          toolType: "bash",
          output: "Saved to file:///Users/me/private.png.",
        }),
      ),
    ).toEqual([]);

    expect(
      extractToolCallImages(
        makeToolMeta({
          callId: "read-code",
          tool: "Read",
          toolType: "read",
          input: { file_path: "/repo/tool-images.test.ts" },
          output: 'expect("Saved to file:///tmp/shot.png.")',
        }),
        "/repo",
      ),
    ).toEqual([]);

    expect(
      extractToolCallImages(
        makeToolMeta({
          callId: "mcp-text-and-image",
          tool: "playwright.screenshot",
          toolType: "generic",
          output: "Saved to file:///tmp/not-odt.png.",
          resultContent: [
            {
              kind: "file",
              file: {
                downloadUri: "data:image/png;base64,CCCC",
                mime: "image/png",
                name: "Viewport",
              },
            },
          ],
        }),
      ),
    ).toEqual([
      {
        kind: "data_uri",
        id: "tool-img:mcp-text-and-image:0",
        uri: "data:image/png;base64,CCCC",
        mediaType: "image/png",
        name: "Viewport",
      },
    ]);
  });

  test("does not turn intact remote file.uri entries into deferred_tool_image slots under compact history", () => {
    expect(
      extractToolCallImages(
        makeToolMeta({
          callId: "mcp-remote",
          tool: "analytics.plot",
          toolType: "generic",
          detailsOmitted: { output: true },
          resultContent: [
            {
              kind: "file",
              file: {
                uri: "https://example.com/chart.png",
                mime: "image/png",
                name: "Chart",
              },
            },
          ],
        }),
      ),
    ).toEqual([]);
  });
});

describe("readToolRunImages", () => {
  test("deduplicates repeated image reads, advances revision on completion, and keeps order", () => {
    const rows: ToolRunRow[] = [
      makeRunRow(
        "r1",
        makeToolMeta({
          callId: "c1",
          status: "completed",
          endedAtMs: 1000,
          input: { file_path: "/repo/a.png" },
        }),
      ),
      makeRunRow(
        "r2",
        makeToolMeta({
          callId: "c2",
          status: "completed",
          input: { file_path: "/repo/notes.md" },
        }),
      ),
      makeRunRow(
        "r3",
        makeToolMeta({
          callId: "c3",
          status: "running",
          input: { file_path: "/repo/b.png" },
        }),
      ),
      makeRunRow(
        "r4",
        makeToolMeta({
          callId: "c4",
          status: "completed",
          endedAtMs: 2000,
          input: { file_path: "/repo/a.png" },
        }),
      ),
    ];

    expect(readToolRunImages(rows, "/repo")).toEqual([
      {
        kind: "local_file",
        id: "local:/repo/a.png",
        path: "/repo/a.png",
        name: "a.png",
        revision: "c4:2000",
        pending: false,
      },
      {
        kind: "local_file",
        id: "local:/repo/b.png",
        path: "/repo/b.png",
        name: "b.png",
        revision: "c3:running",
        pending: true,
      },
    ]);
  });
});
