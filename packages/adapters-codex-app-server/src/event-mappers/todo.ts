import type { AgentSessionTodoItem, NormalizeAgentSessionTodoInput } from "@openducktor/core";
import type { CodexAppServerJsonValue } from "@openducktor/contracts";
import { normalizeAgentSessionTodoList } from "@openducktor/core";
import {
  arrayFromCodexJsonValue,
  codexNamespacedToolName,
  extractStringField,
  isPlainObject,
  readCodexObject,
} from "../codex-app-server-shared";
import type {
  CodexCanonicalEvent,
  CodexMappingContext,
  CodexMappingResult,
} from "../codex-canonical-events";
import { emptyCodexMappingResult } from "../codex-canonical-events";
import type { CodexEventMapper, CodexTimedThreadItem } from "../codex-event-mapper";
import { codexDynamicToolErrorFromItem } from "../codex-tool-error-extractor";
import { type CodexToolTimingFields, codexToolTimingFields } from "../codex-tool-timing";
import type { CodexNotificationRecord, CodexThreadHistoryReadResponse } from "../types";

type CodexDynamicToolCallItem = Extract<CodexTimedThreadItem, { type: "dynamicToolCall" }>;
type CodexPlanItem = Extract<CodexTimedThreadItem, { type: "plan" }>;
type CodexPlanUpdatedPayload = Extract<
  CodexNotificationRecord,
  { method: "turn/plan/updated" }
>["params"];
type CodexJsonObject = Record<string, CodexAppServerJsonValue>;

/** Todo events name only the thread. The todo read of a thread has no runtime. */
type CodexTodoContext = Omit<CodexMappingContext, "runtimeId">;

type CodexTodoUpdate = {
  explanation?: string;
  todos: AgentSessionTodoItem[];
};

const normalizePlanTextStatus = (value: string): AgentSessionTodoItem["status"] | null => {
  const normalized = value.toLowerCase().replace(/[\s-]+/g, "_");
  if (normalized === "x" || normalized === "done" || normalized === "completed") {
    return "completed";
  }
  if (normalized === "in_progress" || normalized === "active" || normalized === "doing") {
    return "in_progress";
  }
  if (normalized === "pending" || normalized === "todo" || normalized === " ") {
    return "pending";
  }
  if (normalized === "cancelled" || normalized === "canceled") {
    return "cancelled";
  }
  return null;
};

type CodexPlanTextTodo = {
  id: NormalizeAgentSessionTodoInput["id"];
  content: NormalizeAgentSessionTodoInput["content"];
  status: string;
};

const codexTodoItemsFromPlanText = (text: string): CodexPlanTextTodo[] => {
  const todos: CodexPlanTextTodo[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const checkboxMatch = line.match(/^\s*(?:[-*+]\s+|\d+[.)]\s+)\[([ xX~-])\]\s+(.+?)\s*$/);
    if (checkboxMatch) {
      const status = normalizePlanTextStatus(checkboxMatch[1] ?? " ") ?? "pending";
      const content = checkboxMatch[2]?.trim() ?? "";
      if (content.length > 0) {
        todos.push({ id: `codex-plan-text:${index}`, content, status });
      }
      continue;
    }

    const statusMatch = line.match(
      /^\s*(?:[-*+]\s+|\d+[.)]\s+)(?:\*\*)?(pending|todo|in[\s_-]?progress|active|doing|completed|done|cancelled|canceled)(?:\*\*)?\s*[:\-–]\s+(.+?)\s*$/i,
    );
    if (!statusMatch) {
      continue;
    }
    const status = normalizePlanTextStatus(statusMatch[1] ?? "");
    const content = statusMatch[2]?.trim() ?? "";
    if (status && content.length > 0) {
      todos.push({ id: `codex-plan-text:${index}`, content, status });
    }
  }
  return todos;
};

type CodexTodoItemSource =
  | { kind: "structured"; items: CodexAppServerJsonValue[] }
  | { kind: "plan_text"; items: CodexPlanTextTodo[] };

const codexTodoItemsFromPayload = (payload: CodexJsonObject): CodexTodoItemSource => {
  const todo = arrayFromCodexJsonValue(payload.todo);
  if (todo.length > 0) {
    return { kind: "structured", items: todo };
  }
  const plan = arrayFromCodexJsonValue(payload.plan);
  if (plan.length > 0) {
    return { kind: "structured", items: plan };
  }
  const text = extractStringField(payload, ["text"]);
  return { kind: "plan_text", items: text ? codexTodoItemsFromPlanText(text) : [] };
};

const codexTodoToolInputFromPayload = (payload: CodexJsonObject) => {
  const source = codexTodoItemsFromPayload(payload);
  if (source.items.length === 0) {
    return null;
  }
  const todos =
    source.kind === "plan_text"
      ? source.items.map((item) => ({ step: item.content, status: item.status }))
      : source.items.filter(isPlainObject).map((item) => ({
          step: extractStringField(item, ["step", "content", "text", "title"]) ?? "",
          status: extractStringField(item, ["status"]) ?? "pending",
        }));
  if (todos.length === 0) {
    return null;
  }
  const explanation = extractStringField(payload, ["explanation"]);
  if (!explanation) {
    return { todos };
  }
  return { explanation, todos };
};

const codexTodoUpdateFromPayload = (payload: CodexJsonObject): CodexTodoUpdate | null => {
  const source = codexTodoItemsFromPayload(payload);
  if (source.items.length === 0) {
    return null;
  }
  const todos = normalizeAgentSessionTodoList(
    source.kind === "plan_text"
      ? source.items
      : source.items.filter(isPlainObject).map((item, index) => {
          const todo: NormalizeAgentSessionTodoInput = {
            id: extractStringField(item, ["id", "todoId", "todo_id"]) ?? `codex-todo:${index}`,
            content: extractStringField(item, ["content", "text", "title", "step"]) ?? "",
          };
          const status = extractStringField(item, ["status"]);
          if (status !== null) {
            todo.status = status;
          }
          const priority = extractStringField(item, ["priority"]);
          if (priority !== null) {
            todo.priority = priority;
          }
          return todo;
        }),
  );
  if (todos.length === 0) {
    return null;
  }
  const explanation = extractStringField(payload, ["explanation"]);
  if (!explanation) {
    return { todos };
  }
  return { explanation, todos };
};

const codexTodoUpdateFromToolCall = (
  toolName: string,
  input: Record<string, CodexAppServerJsonValue> | null | undefined,
): CodexTodoUpdate | null => {
  const tool = toolName.split(/[./]/).filter(Boolean).at(-1) ?? toolName;
  if (tool !== "update_plan" && tool !== "todo_write") {
    return null;
  }
  return input ? codexTodoUpdateFromPayload(input) : null;
};

const todoToolCanonicalEvents = (
  update: CodexTodoUpdate,
  input: Record<string, CodexAppServerJsonValue>,
  ctx: CodexTodoContext,
  ids: {
    messageId: string;
    partId: string;
    callId: string;
    rawToolName: string;
  } & CodexToolTimingFields,
): CodexCanonicalEvent[] => [
  {
    ...ctx,
    kind: "tool",
    invocation: {
      ...ids,
      status: "completed",
      displayLabel: "todo",
      input,
      output: "Plan updated",
      metadata: { codexTodoUpdate: true },
    },
  },
  { ...ctx, kind: "todo_update", todos: update.todos },
];

const completedDynamicToolCallEvents = (
  item: CodexDynamicToolCallItem,
  ctx: CodexTodoContext,
): CodexMappingResult => {
  const error = codexDynamicToolErrorFromItem(item);
  if (item.success === false || error || item.status !== "completed") {
    return emptyCodexMappingResult();
  }
  const rawToolName = codexNamespacedToolName(item.namespace, item.tool);
  const input = readCodexObject(item.arguments);
  const update = codexTodoUpdateFromToolCall(rawToolName, input);
  if (!update || !input) {
    return emptyCodexMappingResult();
  }
  const displayInput = codexTodoToolInputFromPayload(input) ?? input;
  const partId = item.id;
  const timing = codexToolTimingFields(item);
  return {
    handled: true,
    events: todoToolCanonicalEvents(update, displayInput, ctx, {
      messageId: partId,
      partId,
      callId: partId,
      rawToolName,
      ...timing,
    }),
  };
};

const planItemEvents = (item: CodexPlanItem, ctx: CodexTodoContext): CodexMappingResult => {
  const payload = { text: item.text };
  const input = codexTodoToolInputFromPayload(payload);
  const update = codexTodoUpdateFromPayload(payload);
  if (!input || !update) {
    return emptyCodexMappingResult();
  }
  const partId = item.id;
  const timing = codexToolTimingFields(item);
  return {
    handled: true,
    events: todoToolCanonicalEvents(update, input, ctx, {
      messageId: partId,
      partId,
      callId: partId,
      rawToolName: "update_plan",
      ...timing,
    }),
  };
};

const completedItemEvents = (
  item: CodexTimedThreadItem,
  ctx: CodexTodoContext,
): CodexMappingResult =>
  item.type === "dynamicToolCall"
    ? completedDynamicToolCallEvents(item, ctx)
    : emptyCodexMappingResult();

const threadItemEvents = (item: CodexTimedThreadItem, ctx: CodexTodoContext): CodexMappingResult =>
  item.type === "plan" ? planItemEvents(item, ctx) : completedItemEvents(item, ctx);

const planUpdatedEvents = (
  payload: CodexPlanUpdatedPayload,
  ctx: CodexTodoContext,
  nextSequence: () => number,
): CodexMappingResult => {
  const input = codexTodoToolInputFromPayload(payload);
  const update = codexTodoUpdateFromPayload(payload);
  if (!input || !update) {
    return emptyCodexMappingResult();
  }
  const turnId = ctx.turnId ?? ctx.threadId;
  const partId = `${turnId}-update-plan-${nextSequence()}`;
  return {
    handled: true,
    events: todoToolCanonicalEvents(update, input, ctx, {
      messageId: turnId,
      partId,
      callId: partId,
      rawToolName: "update_plan",
    }),
  };
};

export const createTodoMapper = (): CodexEventMapper => {
  let livePlanUpdateSequence = 0;
  return {
    name: "todo",
    fromLive(input, ctx) {
      if (input.kind === "notification" && input.notification.method === "turn/plan/updated") {
        return planUpdatedEvents(input.notification.params, ctx, () => ++livePlanUpdateSequence);
      }
      if (input.kind === "item_completed") {
        return completedItemEvents(input.item, ctx);
      }
      return emptyCodexMappingResult();
    },
    fromThreadItem: (input, ctx) => threadItemEvents(input.item, ctx),
  };
};

export const codexTodosFromThreadRead = (
  value: CodexThreadHistoryReadResponse,
): AgentSessionTodoItem[] => {
  let latestTodos: AgentSessionTodoItem[] = [];
  for (const turn of value.thread.turns) {
    for (const item of turn.items) {
      const { events } = threadItemEvents(item, { threadId: "codex-thread" });
      const todoEvent = events.findLast((event) => event.kind === "todo_update");
      if (todoEvent) {
        latestTodos = todoEvent.todos;
      }
    }
  }
  return latestTodos;
};
