import {
  CreateTaskInputSchema,
  publicTaskSchema,
  SearchTasksInputSchema,
  searchTasksResultSchema,
} from "@openducktor/contracts";
import { z } from "zod";
import type { AgentChatTaskToolName } from "../send/agent-chat.types";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { getToolLifecyclePhase, hasNonEmptyInput, hasNonEmptyText } from "./tool-lifecycle";
import { parseToolOutput } from "./tool-output-utils";

// Non-strict projection so transcripts stay readable across summary schema changes (for example,
// older outputs that echoed description).
const transcriptTaskToolTaskSchema = z.object({
  id: publicTaskSchema.shape.id,
  title: publicTaskSchema.shape.title,
  status: publicTaskSchema.shape.status,
  priority: publicTaskSchema.shape.priority,
  issueType: publicTaskSchema.shape.issueType,
  labels: publicTaskSchema.shape.labels,
  description: z.string().optional(),
});

/**
 * Projected task shown in a transcript card.
 * `description` is a string (including `""`) when recorded by the call output or input, which
 * blocks fallback to the live task; `undefined` lets the card fall back to the live task.
 */
export type TranscriptTaskToolTask = z.infer<typeof transcriptTaskToolTaskSchema>;

const transcriptTaskSummarySchema = z.object({ task: transcriptTaskToolTaskSchema });

const transcriptSearchTasksResultSchema = z.object({
  results: z.array(transcriptTaskSummarySchema),
  totalCount: searchTasksResultSchema.shape.totalCount,
});

const inputDescriptionSchema = z.string().trim();

const hasToolOutput = (meta: ToolMeta): boolean => hasNonEmptyText(meta.output);

const readInputDescription = (meta: ToolMeta): string | undefined => {
  const raw = meta.input?.description;
  if (raw === undefined) return undefined;
  const parsed = inputDescriptionSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
};

const taskSearchSummary = (meta: ToolMeta): string => {
  const input = SearchTasksInputSchema.safeParse(meta.input);
  const filters: string[] = [];
  if (input.success) {
    const { title, status, issueType, priority, tags, limit } = input.data;
    if (title) filters.push(`title: ${title}`);
    if (status) filters.push(`status: ${status}`);
    if (issueType) filters.push(`type: ${issueType}`);
    if (priority !== undefined) filters.push(`priority: P${priority}`);
    if (tags) filters.push(`tags: ${tags.join(", ")}`);
    filters.push(`limit: ${limit}`);
  } else {
    filters.push(meta.input ? "Invalid search filters" : "Waiting for filters");
  }
  const phase = getToolLifecyclePhase(meta);
  // A runtime can report a finished MCP call without its result, so only a result can be invalid.
  if (phase === "completed" && hasToolOutput(meta)) {
    const result = parseToolOutput(transcriptSearchTasksResultSchema, meta.output);
    if (result) {
      const { totalCount, results } = result;
      const count = `${totalCount} ${totalCount === 1 ? "result" : "results"}`;
      filters.unshift(results.length < totalCount ? `${count}, ${results.length} returned` : count);
    } else {
      filters.push("Invalid search result");
    }
  }
  if (phase === "failed") filters.push(meta.error || "Tool failed");
  if (phase === "cancelled") filters.push("Tool cancelled");
  return filters.join(" · ");
};

/** The task that a completed create or update call returned, with its recorded description. */
export const resolveTaskToolTask = (
  tool: AgentChatTaskToolName,
  meta: ToolMeta,
): TranscriptTaskToolTask | null => {
  if (tool !== "create_task" && tool !== "update_task") return null;
  if (getToolLifecyclePhase(meta) !== "completed") return null;
  const task = parseToolOutput(transcriptTaskSummarySchema, meta.output)?.task;
  if (!task) return null;
  if (task.description !== undefined) return task;
  const inputDescription = readInputDescription(meta);
  if (inputDescription !== undefined) return { ...task, description: inputDescription };
  if (tool === "create_task" && hasNonEmptyInput(meta.input)) return { ...task, description: "" };
  return task;
};

/** The summary of a task tool call: search filters and results, or the task title. */
export const buildTaskToolSummary = (
  tool: AgentChatTaskToolName,
  meta: ToolMeta,
  task: TranscriptTaskToolTask | null,
): string => {
  const phase = getToolLifecyclePhase(meta);
  if (tool === "search_tasks") return taskSearchSummary(meta);
  if (phase === "failed") return meta.error || "Tool failed";
  if (phase === "cancelled") return "Tool cancelled";
  if (task) return task.title;
  if (phase === "completed" && hasToolOutput(meta)) return "Invalid task result";
  const title = CreateTaskInputSchema.shape.title.safeParse(meta.input?.title);
  if (title.success) return title.data;
  if (phase === "completed") {
    const taskId = meta.input?.taskId;
    return tool === "update_task"
      ? `Updated ${hasNonEmptyText(taskId) ? taskId.trim() : "task"}`
      : "Created task";
  }
  return tool === "update_task" ? "Updating task" : "Creating task";
};

/** A completed create or update call without a valid task shows an alert. */
export const showsInvalidTaskToolAlert = (
  tool: AgentChatTaskToolName,
  meta: ToolMeta,
  task: TranscriptTaskToolTask | null,
): boolean =>
  (tool === "create_task" || tool === "update_task") &&
  getToolLifecyclePhase(meta) === "completed" &&
  hasToolOutput(meta) &&
  task === null;

export const INVALID_TASK_TOOL_RESULT_MESSAGE =
  "OpenDucktor returned an invalid task result. Open the tool details to inspect the response.";
