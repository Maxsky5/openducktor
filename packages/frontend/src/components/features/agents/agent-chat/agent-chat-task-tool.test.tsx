import { expect, test } from "bun:test";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { createPublicTaskSummaryFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { TaskSnapshotContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import { RouterWithActivity } from "@/test-utils/router-with-activity";
import { WorkflowTestProvider } from "@/test-utils/workflow-provider";
import { createMessageCardElement } from "./agent-chat-message-card-test-harness";

const DEFAULT_DESCRIPTION = "Focus search with the keyboard.";

const task = (id = "task-1") => createPublicTaskSummaryFixture({ id, labels: ["accessibility"] });

const createToolElement = (tool: string, fields: Partial<ToolMeta>) =>
  createMessageCardElement({
    message: {
      id: "m1",
      role: "tool",
      content: "",
      timestamp: "2026-09-08T10:00:00.000Z",
      meta: {
        kind: "tool",
        partId: "p1",
        callId: "c1",
        tool,
        toolType: "generic",
        status: "completed",
        ...fields,
      },
    },
  });

const renderTool = (tool: string, fields: Partial<ToolMeta>): string =>
  renderToStaticMarkup(createToolElement(tool, fields));

const renderDescriptionPreview = (description: string) => {
  const html = renderTool("odt_create_task", {
    input: { description },
    output: JSON.stringify({ task: task() }),
  });
  const document = new DOMParser().parseFromString(html, "text/html");
  return { html, document, preview: document.querySelector("[data-task-id] .markdown-body") };
};

test("renders create_task through the real message card as a Kanban-style task", () => {
  const html = renderTool("openducktor_odt_create_task", {
    input: { description: DEFAULT_DESCRIPTION },
    output: JSON.stringify({ task: task() }),
  });
  expect(html).toContain('aria-label="create_task"');
  expect(html).toContain('data-task-id="task-1"');
  expect(html).toContain("Add task search shortcut");
  expect(html).toContain("accessibility");
  expect(html).toContain("P2");
  expect(html).not.toContain("odt_create_task");
  const document = new DOMParser().parseFromString(html, "text/html");
  const section = document.querySelector("section");
  const regularTool = section?.firstElementChild;
  expect(regularTool?.querySelector('[data-slot="tool-line"]')?.textContent).toContain(
    "create_task",
  );
  expect(regularTool?.querySelector("details")).toBeNull();
  expect(regularTool?.nextElementSibling?.getAttribute("data-task-id")).toBe("task-1");
  const card = document.querySelector('[data-task-id="task-1"]');
  expect(card?.querySelector("h3")?.textContent).toBe("Add task search shortcut");
  expect(card?.textContent?.indexOf("Add task search shortcut")).toBeLessThan(
    card?.textContent?.indexOf("task-1") ?? -1,
  );
  expect(card?.querySelector(".markdown-body")?.textContent?.trim()).toBe(DEFAULT_DESCRIPTION);
  const openButton = card?.querySelector('button[aria-label="Open task details"]');
  expect(openButton?.textContent).toBe("Open");
  expect(openButton?.querySelector("svg.lucide-square-arrow-out-up-right")).not.toBeNull();
  expect(openButton?.parentElement?.textContent).toContain("task-1");
  expect(card?.querySelector("a[href]")).toBeNull();
  expect(card?.classList.contains("mb-3")).toBe(true);
});

test("renders search_tasks as a regular tool with filters and counts, never task cards", () => {
  const html = renderTool("odt_search_tasks", {
    input: {
      title: "login",
      status: "open",
      issueType: "feature",
      priority: 0,
      tags: ["auth", "web"],
      limit: 2,
    },
    output: JSON.stringify({
      results: [{ task: task() }, { task: task("task-2") }],
      limit: 2,
      totalCount: 5,
      hasMore: true,
    }),
  });
  expect(html).not.toContain("data-task-id");
  const document = new DOMParser().parseFromString(html, "text/html");
  const summary = document.querySelector('[data-slot="tool-line"]');
  expect(summary?.textContent).toContain(
    "5 results, 2 returned · title: login · status: open · type: feature · priority: P0 · tags: auth, web · limit: 2",
  );
  expect(document.querySelectorAll("h3")).toHaveLength(0);
  expect(document.querySelector("details")).toBeNull();
  const empty = renderTool("odt_search_tasks", {
    input: { limit: 10 },
    output: JSON.stringify({ results: [], limit: 10, totalCount: 0, hasMore: false }),
  });
  expect(empty).toContain("0 results · limit: 10");
  expect(empty).not.toContain("data-task-id");
});

test("search shows filters while pending and does not invent a count on failure", () => {
  for (const status of ["pending", "running", "error"] as const) {
    const html = renderTool("odt_search_tasks", {
      status,
      input: { status: "open", limit: 2 },
      error: "Search unavailable",
      output: "malformed",
    });
    const document = new DOMParser().parseFromString(html, "text/html");
    const summary = document.querySelector('[data-slot="tool-line"]')?.textContent;
    if (status !== "error") expect(summary).toContain("status: open · limit: 2");
    expect(summary).not.toContain("results");
    if (status === "error") expect(summary).toContain("Search unavailable");
    expect(document.querySelectorAll("[data-task-id], h3")).toHaveLength(0);
  }
});

test("renders the description as a bounded markdown preview inside the five-line clamp", () => {
  const description = ["### Context", "", "- Failure: CI run", "", "b".repeat(4000)].join("\n");
  const { document, preview } = renderDescriptionPreview(description);
  expect(preview?.classList.contains("line-clamp-5")).toBe(true);
  expect(preview?.querySelector("h3")?.textContent).toBe("Context");
  expect(preview?.querySelector("li")?.textContent).toBe("Failure: CI run");
  expect(preview?.textContent).toContain("b".repeat(200));
  expect(preview?.textContent).not.toContain("b".repeat(1000));
  const card = document.querySelector("[data-task-id]");
  expect(card?.innerHTML).not.toContain("### Context");
  expect(card?.innerHTML).not.toContain("b".repeat(1000));
});

test("renders a task asset image as preview alt text without a task context alert", () => {
  const assetId = "550e8400-e29b-41d4-a716-446655440000";
  const description = [
    `![Screenshot](odt-asset:${assetId} "shot.png")`,
    `![](odt-asset:${assetId} "diagram.png")`,
    "",
    "b".repeat(2000),
  ].join("\n");
  const { html, document, preview } = renderDescriptionPreview(description);
  expect(preview?.classList.contains("line-clamp-5")).toBe(true);
  expect(preview?.textContent).toContain("Screenshot");
  expect(preview?.textContent).toContain("diagram.png");
  expect(preview?.querySelector("svg.lucide-image")).not.toBeNull();
  expect(preview?.textContent).not.toContain("b".repeat(1000));
  expect(html).not.toContain("task context is unavailable");
  expect(document.querySelector("[data-task-id] img")).toBeNull();
});

test("labels a malformed task asset reference without a task context alert", () => {
  const { html, document, preview } = renderDescriptionPreview("![](odt-asset:not-a-uuid)");
  expect(preview?.textContent).toContain("Image");
  expect(html).not.toContain("task asset reference is invalid");
  expect(document.querySelector("[data-task-id] img")).toBeNull();
});

test("renders a description link as text without an anchor", () => {
  const description = "See [the docs](https://example.com/docs) for details.";
  const { preview } = renderDescriptionPreview(description);
  expect(preview?.textContent).toContain("the docs");
  expect(preview?.querySelector("a[href]")).toBeNull();
});

test("does not load a remote image in the description preview", () => {
  const { document, preview } = renderDescriptionPreview(
    "![Architecture](https://example.com/diagram.png)",
  );
  expect(preview?.textContent).toContain("Architecture");
  expect(document.querySelector("[data-task-id] img")).toBeNull();
});

test("strips front matter and renders a diagram fence as code in the description preview", () => {
  const description = [
    "---",
    "priority: high",
    "---",
    "",
    "Body text here.",
    "",
    "```mermaid",
    "graph TD",
    "  A --> B",
  ].join("\n");
  const { preview } = renderDescriptionPreview(description);
  expect(preview?.textContent).toContain("Body text here.");
  expect(preview?.textContent).not.toContain("priority: high");
  expect(preview?.textContent).toContain("graph TD");
  expect(preview?.querySelector(".language-mermaid")).not.toBeNull();
  expect(preview?.querySelector("[aria-label='Mermaid diagram']")).toBeNull();
  expect(preview?.querySelector("svg")).toBeNull();
});

test("keeps rendering historical create_task outputs that still include description", () => {
  const html = renderTool("openducktor_odt_create_task", {
    output: JSON.stringify({ task: { ...task(), description: DEFAULT_DESCRIPTION } }),
  });
  const document = new DOMParser().parseFromString(html, "text/html");
  const preview = document.querySelector("[data-task-id] .markdown-body");
  expect(preview?.textContent?.trim()).toBe(DEFAULT_DESCRIPTION);
});

test.each([
  { tool: "odt_create_task", input: { title: "Draft task" } },
  { tool: "odt_update_task", input: { taskId: "task-1", title: "Draft task" } },
])("$tool shows no task card before completion or after failure", ({ tool, input }) => {
  for (const status of ["pending", "running", "error"] as const) {
    const fields: Partial<ToolMeta> = { status, input };
    if (status === "error") fields.error = "Database unavailable";
    const html = renderTool(tool, fields);
    expect(html).not.toContain("data-task-id");
    if (status === "error") expect(html).toContain("Database unavailable");
    else expect(html).toContain("Draft task");
  }
});

const INCOMPLETE_TASK = JSON.stringify({ task: { id: "fake", title: "Incomplete" } });
test.each([
  { tool: "odt_create_task", output: "not JSON" },
  { tool: "odt_create_task", output: INCOMPLETE_TASK },
  { tool: "odt_update_task", output: "not JSON" },
  { tool: "odt_update_task", output: INCOMPLETE_TASK },
])(
  "$tool reports the invalid output $output without fabricating a task card",
  ({ tool, output }) => {
    const html = renderTool(tool, { output });
    expect(html).toContain("invalid task result. Open the tool details");
    expect(html).not.toContain("data-task-id");
  },
);

test("renders update_task through the real message card as a Kanban-style task", () => {
  const html = renderTool("openducktor_odt_update_task", {
    input: { taskId: "task-1" },
    output: JSON.stringify({ task: { ...task(), title: "Renamed task", priority: 1 } }),
  });
  expect(html).toContain('aria-label="update_task"');
  expect(html).toContain('data-task-id="task-1"');
  expect(html).toContain("Renamed task");
  expect(html).toContain("P1");
  expect(html).not.toContain("odt_update_task");
});

test("falls back to the live task description on update_task and hides it when cleared with whitespace", () => {
  const snapshot = {
    tasks: [createTaskCardFixture({ id: "task-1", description: "Live task description." })],
    isLoadingTasks: false,
  };
  const renderWithSnapshot = (fields: Partial<ToolMeta>) =>
    renderToStaticMarkup(
      <TaskSnapshotContext value={snapshot}>
        {createToolElement("openducktor_odt_update_task", fields)}
      </TaskSnapshotContext>,
    );

  const fallbackHtml = renderWithSnapshot({
    input: { taskId: "task-1", priority: 1 },
    output: JSON.stringify({ task: { ...task(), priority: 1 } }),
  });
  const fallbackDoc = new DOMParser().parseFromString(fallbackHtml, "text/html");
  expect(fallbackDoc.querySelector("[data-task-id] .markdown-body")?.textContent?.trim()).toBe(
    "Live task description.",
  );

  const clearedHtml = renderWithSnapshot({
    input: { taskId: "task-1", description: "   \n  " },
    output: JSON.stringify({ task: task() }),
  });
  const clearedDoc = new DOMParser().parseFromString(clearedHtml, "text/html");
  expect(clearedDoc.querySelector("[data-task-id] .markdown-body")).toBeNull();
});

const renderToStaticMarkup = (element: Parameters<typeof renderMarkup>[0]) =>
  renderMarkup(
    <WorkflowTestProvider>
      <RouterWithActivity>{element}</RouterWithActivity>
    </WorkflowTestProvider>,
  );
