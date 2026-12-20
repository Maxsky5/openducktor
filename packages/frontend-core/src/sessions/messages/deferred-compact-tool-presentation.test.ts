import { describe, expect, test } from "bun:test";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import {
  buildComputerUsePresentation,
  hasDeferredFileEditDetails,
  isDeferredFileEditEntry,
  readToolDetailAvailability,
  readToolFileEdits,
} from "./agent-chat-tool-presentation";
import {
  computerUseToolImages,
  extractComputerUseDataUris,
  extractToolCallImages,
} from "./tool-images";

const baseTool = (overrides: Partial<ToolMeta>): ToolMeta => ({
  kind: "tool",
  partId: "part-1",
  callId: "call-1",
  tool: "edit",
  toolType: "file_edit",
  status: "completed",
  ...overrides,
});

describe("deferred compact tool presentation", () => {
  test("reports expandable input and output when compact history omitted them", () => {
    const meta = baseTool({
      tool: "bash",
      toolType: "bash",
      detailsOmitted: { input: true, output: true },
    });
    expect(readToolDetailAvailability(meta)).toEqual({
      hasInput: true,
      hasOutput: true,
      hasError: false,
    });
  });

  test("marks deferred file_edit diffs and empty fileContent as lazy path cards without diffUnavailable", () => {
    const withEmptyDiff = baseTool({
      fileDiffs: [
        { file: "/repo/src/a.ts", type: "modified", additions: 5, deletions: 2, diff: "" },
      ],
      detailsOmitted: { output: true },
    });
    expect(hasDeferredFileEditDetails(withEmptyDiff)).toBe(true);
    expect(readToolFileEdits(withEmptyDiff, "/repo")).toEqual({
      edits: [
        { kind: "path", filePath: "src/a.ts", additions: 5, deletions: 2, changeType: "modified" },
      ],
      diffUnavailable: false,
    });

    const withEmptyContent = baseTool({
      fileContent: [{ file: "/repo/src/new.ts", type: "added", content: "" }],
      detailsOmitted: { output: true },
    });
    expect(readToolFileEdits(withEmptyContent, "/repo")).toEqual({
      edits: [
        { kind: "path", filePath: "src/new.ts", additions: 0, deletions: 0, changeType: "added" },
      ],
      diffUnavailable: false,
    });
  });

  test("exposes deferred screenshot slots and counts for compacted computer_use calls", () => {
    const meta = baseTool({
      tool: "computer_use",
      toolType: "computer_use",
      computerUse: {
        action: "Take screenshot",
        omittedImages: [{ mimeType: "image/png" }, { mimeType: "image/jpeg" }],
      },
      detailsOmitted: { output: true },
    });
    const presentation = buildComputerUsePresentation(meta);
    expect(presentation.screenshotLabel).toBe("Screenshots (2)");
    expect(presentation.hasDetails).toBe(false);

    const images = computerUseToolImages(meta);
    expect(images).toEqual([
      {
        kind: "deferred_tool_image",
        id: "cua:call-1:0",
        callId: "call-1",
        meta,
        imageIndex: 0,
        mediaType: "image/png",
        name: "Computer Use screenshot 1",
        source: "computer_use",
      },
      {
        kind: "deferred_tool_image",
        id: "cua:call-1:1",
        callId: "call-1",
        meta,
        imageIndex: 1,
        mediaType: "image/jpeg",
        name: "Computer Use screenshot 2",
        source: "computer_use",
      },
    ]);
    expect(extractToolCallImages(meta)).toEqual(images);

    const uris = extractComputerUseDataUris({
      action: "Take screenshot",
      images: [
        { mimeType: "image/png", dataBase64: "AQID" },
        { mimeType: "image/jpeg", dataBase64: "BAUG" },
      ],
    });
    expect(uris.get(0)).toBe("data:image/png;base64,AQID");
    expect(uris.get(1)).toBe("data:image/jpeg;base64,BAUG");
  });

  test("preserves write-input kind on compacted Claude Write calls, non-local deferred raster images, and empty-preview CUA details", () => {
    const compactedWrite = baseTool({
      tool: "Write",
      toolType: "file_edit",
      input: { file_path: "/repo/src/new-file.ts" },
      detailsOmitted: { input: true },
    });
    const writeEdits = readToolFileEdits(compactedWrite, "/repo");
    expect(writeEdits.diffUnavailable).toBe(false);
    expect(writeEdits.edits).toEqual([
      {
        kind: "write-input",
        filePath: "src/new-file.ts",
        content: "",
        additions: 0,
        deletions: 0,
      },
    ]);
    expect(isDeferredFileEditEntry(writeEdits.edits[0]!, compactedWrite)).toBe(true);

    const strippedInlineRaster = baseTool({
      tool: "custom_capture",
      toolType: "generic",
      detailsOmitted: { output: true },
      resultContent: [
        {
          kind: "file",
          file: {
            name: "remote.png",
            mime: "image/png",
          },
        },
      ],
    });
    expect(extractToolCallImages(strippedInlineRaster)).toEqual([
      {
        kind: "deferred_tool_image",
        id: "deferred:call-1:0",
        callId: "call-1",
        meta: strippedInlineRaster,
        imageIndex: 0,
        mediaType: "image/png",
        name: "remote.png",
      },
    ]);

    const emptyPreviewCua = baseTool({
      tool: "computer_use",
      toolType: "computer_use",
      computerUse: { action: "Run script" },
      detailsOmitted: { input: true },
    });
    expect(buildComputerUsePresentation(emptyPreviewCua).hasDetails).toBe(true);
  });
});
