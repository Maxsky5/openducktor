import {
  agentSessionTodoPayloadListSchema,
  agentToolDataSchema,
  type AgentToolData,
} from "@openducktor/contracts";
import { z } from "zod";
import { type AgentSessionTodoItem, normalizeAgentSessionTodoList } from "@openducktor/core";

const todoJsonValueSchema = z.json();
const todoOutputListSchema = agentSessionTodoPayloadListSchema();
const todoInputListSchema = agentSessionTodoPayloadListSchema({ allowStringEntries: true });

export const parseTodosFromToolOutput = (
  output: string | undefined,
): AgentSessionTodoItem[] | null => {
  if (!output || output.trim().length === 0) {
    return null;
  }
  try {
    const parsed = todoJsonValueSchema.parse(JSON.parse(output));
    if (Array.isArray(parsed)) {
      return normalizeAgentSessionTodoList(todoOutputListSchema.parse(parsed));
    }
    const record = agentToolDataSchema.safeParse(parsed);
    if (record.success && Array.isArray(record.data.todos)) {
      return normalizeAgentSessionTodoList(todoOutputListSchema.parse(record.data.todos));
    }
    return null;
  } catch {
    return null;
  }
};

export const parseTodosFromToolInput = (
  input: AgentToolData | undefined,
): AgentSessionTodoItem[] | null => {
  if (!input) {
    return null;
  }
  let rawTodos = input.todos;
  if (!Array.isArray(rawTodos)) {
    rawTodos = input.items;
  }
  if (!Array.isArray(rawTodos)) {
    return null;
  }

  const parsed = todoInputListSchema.parse(rawTodos);
  const normalized = normalizeAgentSessionTodoList(parsed);

  return normalized.length > 0 ? normalized : null;
};

export const mergeTodoListPreservingOrder = (
  previous: AgentSessionTodoItem[],
  incoming: AgentSessionTodoItem[],
): AgentSessionTodoItem[] => {
  const deduped = new Map(incoming.map((todo) => [todo.id, todo]));
  const previousOrder = new Map(previous.map((todo, index) => [todo.id, index]));
  const orderOf = (todo: AgentSessionTodoItem): number =>
    previousOrder.get(todo.id) ?? previous.length;

  return [...deduped.values()].toSorted((a, b) => orderOf(a) - orderOf(b));
};
