import { expect, test } from "bun:test";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import type { PublicTaskSummaryTask } from "@openducktor/contracts";
import { TaskSnapshotContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import { WorkflowTestProvider } from "@/test-utils/workflow-provider";
import { createMessageCardElement } from "./agent-chat-message-card-test-harness";

const DEFAULT_DESCRIPTION = "Focus search with the keyboard.";

const task = (id = "task-1"): PublicTaskSummaryTask => ({
  id,
  title: "Add task search shortcut",
  status: "open",
  priority: 2,
  issueType: "task",
  labels: ["accessibility"],
  createdAt: "2026-09-08T10:00:00.000Z",
  updatedAt: "2026-09-08T10:00:00.000Z",
  workflowArtifacts: {
    spec: { present: false },
    plan: { present: false },
    qaReport: { present: false },
  },
});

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

test("renders create_task through the real message card as a Kanban-style task", () => {
  const html = renderTool("openducktor_odt_create_task", {
    input: { description: DEFAULT_DESCRIPTION },
    output: JSON.stringify({ task: task() }),
  });
  expect(html).toContain('aria-label="create_task"');
  expect(html).toContain('data-task-id="task-1"');
  expect(html).not.toContain("Task created");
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
  expect(html).not.toContain("Tool details");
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

test("keeps a hundred search results out of the transcript", () => {
  const html = renderTool("odt_search_tasks", {
    input: { limit: 100 },
    output: JSON.stringify({
      results: Array.from({ length: 100 }, (_, index) => ({ task: task(`task-${index}`) })),
      limit: 100,
      totalCount: 500,
      hasMore: true,
    }),
  });
  const document = new DOMParser().parseFromString(html, "text/html");
  expect(document.querySelectorAll("[data-task-id], h3")).toHaveLength(0);
  expect(document.querySelector('[data-slot="tool-line"]')?.textContent).toContain(
    "500 results, 100 returned",
  );
  expect(document.querySelectorAll("details")).toHaveLength(0);
  expect(html).not.toContain("task-99");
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
  const html = renderTool("odt_create_task", {
    input: { description },
    output: JSON.stringify({ task: task() }),
  });
  const document = new DOMParser().parseFromString(html, "text/html");
  const preview = document.querySelector("[data-task-id] .markdown-body");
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
  const html = renderTool("openducktor_odt_create_task", {
    input: { description },
    output: JSON.stringify({ task: task() }),
  });
  const document = new DOMParser().parseFromString(html, "text/html");
  const preview = document.querySelector("[data-task-id] .markdown-body");
  expect(preview?.classList.contains("line-clamp-5")).toBe(true);
  expect(preview?.textContent).toContain("Screenshot");
  expect(preview?.textContent).toContain("diagram.png");
  expect(preview?.querySelector("svg.lucide-image")).not.toBeNull();
  expect(preview?.textContent).not.toContain("b".repeat(1000));
  expect(html).not.toContain("task context is unavailable");
  expect(document.querySelector("[data-task-id] img")).toBeNull();
});

test("labels a malformed task asset reference without a task context alert", () => {
  const html = renderTool("openducktor_odt_create_task", {
    input: { description: "![](odt-asset:not-a-uuid)" },
    output: JSON.stringify({ task: task() }),
  });
  const document = new DOMParser().parseFromString(html, "text/html");
  const preview = document.querySelector("[data-task-id] .markdown-body");
  expect(preview?.textContent).toContain("Image");
  expect(html).not.toContain("task asset reference is invalid");
  expect(document.querySelector("[data-task-id] img")).toBeNull();
});

test("keeps a preview image chip when the image token crosses the preview budget", () => {
  const description = `${"a".repeat(470)}\n\n![Screenshot](odt-asset:550e8400-e29b-41d4-a716-446655440000 "shot.png")`;
  const html = renderTool("openducktor_odt_create_task", {
    input: { description },
    output: JSON.stringify({ task: task() }),
  });
  const document = new DOMParser().parseFromString(html, "text/html");
  const preview = document.querySelector("[data-task-id] .markdown-body");
  expect(preview?.textContent).toContain("Screenshot");
  expect(preview?.querySelector("svg.lucide-image")).not.toBeNull();
});

test("renders a description link as text without an anchor", () => {
  const description = "See [the docs](https://example.com/docs) for details.";
  const html = renderTool("openducktor_odt_create_task", {
    input: { description },
    output: JSON.stringify({ task: task() }),
  });
  const document = new DOMParser().parseFromString(html, "text/html");
  const preview = document.querySelector("[data-task-id] .markdown-body");
  expect(preview?.textContent).toContain("the docs");
  expect(preview?.querySelector("a[href]")).toBeNull();
});

test("does not load a remote image in the description preview", () => {
  const html = renderTool("openducktor_odt_create_task", {
    input: { description: "![Architecture](https://example.com/diagram.png)" },
    output: JSON.stringify({ task: task() }),
  });
  const document = new DOMParser().parseFromString(html, "text/html");
  const preview = document.querySelector("[data-task-id] .markdown-body");
  expect(preview?.textContent).toContain("Architecture");
  expect(document.querySelector("[data-task-id] img")).toBeNull();
});

test("labels a preview image without alt text or a file name", () => {
  const html = renderTool("openducktor_odt_create_task", {
    input: { description: "![](https://example.com/diagram.png)" },
    output: JSON.stringify({ task: task() }),
  });
  const document = new DOMParser().parseFromString(html, "text/html");
  const preview = document.querySelector("[data-task-id] .markdown-body");
  expect(preview?.textContent).toContain("Image");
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
  const html = renderTool("openducktor_odt_create_task", {
    input: { description },
    output: JSON.stringify({ task: task() }),
  });
  const document = new DOMParser().parseFromString(html, "text/html");
  const preview = document.querySelector("[data-task-id] .markdown-body");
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

test("does not claim task creation before completion or after failure", () => {
  const input = { title: "Draft task" };
  for (const status of ["pending", "running", "error"] as const) {
    const fields: Partial<ToolMeta> = { status, input };
    if (status === "error") fields.error = "Database unavailable";
    const html = renderTool("odt_create_task", fields);
    expect(html).not.toContain("Task created");
    expect(html).not.toContain("data-task-id");
    if (status === "error") expect(html).toContain("Database unavailable");
    else expect(html).toContain("Draft task");
  }
});

test.each(["not JSON", JSON.stringify({ task: { id: "fake", title: "Incomplete" } })])(
  "reports invalid successful output without fabricating a task card",
  (output) => {
    const html = renderTool("odt_create_task", { output });
    expect(html).toContain("invalid task result. Open the tool details");
    expect(html).not.toContain("Task created");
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
  const document = new DOMParser().parseFromString(html, "text/html");
  const section = document.querySelector("section");
  const regularTool = section?.firstElementChild;
  expect(regularTool?.querySelector('[data-slot="tool-line"]')?.textContent).toContain(
    "update_task",
  );
  expect(regularTool?.nextElementSibling?.getAttribute("data-task-id")).toBe("task-1");
  expect(section?.querySelector("details")).toBeNull();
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

test("does not claim a task update before completion or after failure", () => {
  const input = { taskId: "task-1", title: "Draft title" };
  for (const status of ["pending", "running", "error"] as const) {
    const fields: Partial<ToolMeta> = { status, input };
    if (status === "error") fields.error = "Task not found";
    const html = renderTool("odt_update_task", fields);
    expect(html).not.toContain("data-task-id");
    if (status === "error") expect(html).toContain("Task not found");
    else expect(html).toContain("Draft title");
  }
});

test.each(["not JSON", JSON.stringify({ task: { id: "fake", title: "Incomplete" } })])(
  "reports invalid successful update output without fabricating a task card",
  (output) => {
    const html = renderTool("odt_update_task", { output });
    expect(html).toContain("invalid task result");
    expect(html).not.toContain("data-task-id");
  },
);

const renderToStaticMarkup = (element: Parameters<typeof renderMarkup>[0]) =>
  renderMarkup(<WorkflowTestProvider>{element}</WorkflowTestProvider>);
