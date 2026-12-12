import { describe, expect, test } from "bun:test";
import type { PublicTaskSummaryTask } from "@openducktor/contracts";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import {
  buildTaskToolSummary,
  resolveTaskToolTask,
  showsInvalidTaskToolAlert,
} from "./agent-chat-task-tool-model";

const summaryTask: PublicTaskSummaryTask = {
  id: "task-1",
  title: "Fix login",
  status: "open",
  priority: 1,
  issueType: "bug",
  labels: ["auth"],
  createdAt: "2026-09-08T10:00:00.000Z",
  updatedAt: "2026-09-08T10:00:00.000Z",
  workflowArtifacts: {
    spec: { present: false },
    plan: { present: false },
    qaReport: { present: false },
  },
};

const meta = (overrides: Partial<ToolMeta> = {}): ToolMeta => ({
  kind: "tool",
  partId: "part-1",
  callId: "call-1",
  tool: "odt_create_task",
  toolType: "generic",
  status: "completed",
  ...overrides,
});

describe("task tool model", () => {
  test("shows the requested title while a create call runs", () => {
    expect(
      buildTaskToolSummary(
        "create_task",
        meta({ status: "running", input: { title: "Fix login" } }),
        null,
      ),
    ).toBe("Fix login");
    expect(buildTaskToolSummary("update_task", meta({ status: "running" }), null)).toBe(
      "Updating task",
    );
  });

  test("alerts on a completed create call without a valid task", () => {
    const completed = meta({ output: "not json" });
    expect(resolveTaskToolTask("create_task", completed)).toBeNull();
    expect(showsInvalidTaskToolAlert("create_task", completed, null)).toBe(true);
    expect(buildTaskToolSummary("create_task", completed, null)).toBe("Invalid task result");
  });

  test("parses slim and historical task summaries and captures call-input descriptions", () => {
    const projectedTask = {
      id: summaryTask.id,
      title: summaryTask.title,
      status: summaryTask.status,
      priority: summaryTask.priority,
      issueType: summaryTask.issueType,
      labels: summaryTask.labels,
    };
    const slim = meta({ output: JSON.stringify({ task: summaryTask }) });
    const legacy = meta({
      input: { description: "From input" },
      output: JSON.stringify({ task: { ...summaryTask, description: "Saved snapshot" } }),
    });
    const fromInput = meta({
      input: { description: "  From input  " },
      output: JSON.stringify({ task: summaryTask }),
    });
    const cleared = meta({
      input: { description: "   \n\t  " },
      output: JSON.stringify({ task: summaryTask }),
    });
    const createdWithoutDescription = meta({
      input: { title: "Fix login", issueType: "bug", priority: 1 },
      output: JSON.stringify({ task: summaryTask }),
    });
    const updatedWithoutDescription = meta({
      input: { taskId: "task-1", priority: 1 },
      output: JSON.stringify({ task: summaryTask }),
    });
    expect(resolveTaskToolTask("create_task", slim)).toEqual(projectedTask);
    expect(resolveTaskToolTask("update_task", legacy)).toEqual({
      ...projectedTask,
      description: "Saved snapshot",
    });
    expect(resolveTaskToolTask("create_task", fromInput)).toEqual({
      ...projectedTask,
      description: "From input",
    });
    expect(resolveTaskToolTask("update_task", cleared)).toEqual({
      ...projectedTask,
      description: "",
    });
    expect(resolveTaskToolTask("create_task", createdWithoutDescription)).toEqual({
      ...projectedTask,
      description: "",
    });
    expect(resolveTaskToolTask("update_task", updatedWithoutDescription)).toEqual(projectedTask);
    expect(
      buildTaskToolSummary(
        "search_tasks",
        meta({
          tool: "odt_search_tasks",
          input: { limit: 10 },
          output: JSON.stringify({
            results: [{ task: summaryTask }, { task: { ...summaryTask, description: "Legacy" } }],
            limit: 10,
            totalCount: 2,
            hasMore: false,
          }),
        }),
        null,
      ),
    ).toBe("2 results · limit: 10");
  });

  test("shows the input of a completed call whose runtime reports no result", () => {
    // Antigravity reports a finished MCP call without its result.
    const created = meta({ input: { title: "Fix login" } });
    expect(showsInvalidTaskToolAlert("create_task", created, null)).toBe(false);
    expect(buildTaskToolSummary("create_task", created, null)).toBe("Fix login");
    const updated = meta({ tool: "odt_update_task", input: { taskId: "task-1", priority: 3 } });
    expect(showsInvalidTaskToolAlert("update_task", updated, null)).toBe(false);
    expect(buildTaskToolSummary("update_task", updated, null)).toBe("Updated task-1");
    expect(buildTaskToolSummary("search_tasks", meta({ input: { limit: 50 } }), null)).toBe(
      "limit: 50",
    );
  });

  test("summarizes search filters", () => {
    expect(
      buildTaskToolSummary(
        "search_tasks",
        meta({ status: "running", input: { title: "login", limit: 5 } }),
        null,
      ),
    ).toBe("title: login · limit: 5");
  });
});
