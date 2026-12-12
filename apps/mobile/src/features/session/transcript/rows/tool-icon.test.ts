import { describe, expect, test } from "bun:test";
import { toolIcon } from "./tool-icon";

describe("tool icons", () => {
  test("use the desktop icon of each tool type", () => {
    expect(toolIcon({ tool: "read", toolType: "read" })).toBe("file-text");
    expect(toolIcon({ tool: "bash", toolType: "bash" })).toBe("terminal");
    expect(toolIcon({ tool: "todowrite", toolType: "todo" })).toBe("list-todo");
    expect(toolIcon({ tool: "edit", toolType: "file_edit" })).toBe("pencil-line");
    expect(toolIcon({ tool: "AskUserQuestion", toolType: "question" })).toBe("circle-help");
  });

  test("draw a skill as a scroll and other tools as a wrench, as on desktop", () => {
    expect(toolIcon({ tool: "skill", toolType: "generic" })).toBe("scroll-text");
    expect(toolIcon({ tool: "custom", toolType: "generic" })).toBe("wrench");
  });

  test("draw the icon of an ODT tool card in place of the tool type", () => {
    expect(toolIcon({ tool: "odt_apply_workflow_event", toolType: "workflow" }, "workflow")).toBe(
      "workflow",
    );
    expect(
      toolIcon({ tool: "odt_set_pull_request", toolType: "workflow" }, "git-pull-request"),
    ).toBe("git-pull-request");
  });

  test("draw each session tool with its icon, as the lines of a message between agents show it", () => {
    expect(toolIcon({ tool: "openducktor_odt_list_sessions", toolType: "generic" })).toBe("search");
    expect(toolIcon({ tool: "odt_read_session", toolType: "generic" })).toBe("file-text");
    expect(toolIcon({ tool: "odt_send_session_message", toolType: "workflow" }, "workflow")).toBe(
      "send",
    );
    expect(toolIcon({ tool: "odt_wait_session_reply", toolType: "generic" })).toBe("reply");
  });
});
