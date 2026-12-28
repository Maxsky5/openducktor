import { z } from "zod";

export type ParseAgentSessionTodoPayloadOptions = {
  allowStringEntries?: boolean;
};

const looseTodoRecordEntrySchema = z.object({
  id: z.string().optional(),
  todoId: z.string().optional(),
  content: z.string().optional(),
  text: z.string().optional(),
  title: z.string().optional(),
  status: z.string().optional(),
  priority: z.string().optional(),
  completed: z.boolean().optional(),
});
type LooseAgentSessionTodoPayloadRecord = z.output<typeof looseTodoRecordEntrySchema>;

const looseTodoTextEntrySchema = z
  .string()
  .transform((text): LooseAgentSessionTodoPayloadRecord => ({ text }));
const looseTodoEntrySchema = z.union([looseTodoTextEntrySchema, looseTodoRecordEntrySchema]);
const looseTodoEntryListSchema = z.array(z.json()).catch([]);

export type AgentSessionTodoPayloadRecord = {
  id: string;
  content: string;
  status?: string | undefined;
  priority?: string | undefined;
  completed?: boolean | undefined;
};

const normalizeLooseTodoEntry = (
  entry: LooseAgentSessionTodoPayloadRecord,
  fallbackId: string,
): AgentSessionTodoPayloadRecord | null => {
  const id = entry.id?.trim() || entry.todoId?.trim() || fallbackId;
  const content = (entry.content ?? entry.text ?? entry.title ?? "").trim();
  if (!content) {
    return null;
  }

  const todo: AgentSessionTodoPayloadRecord = {
    id,
    content,
  };
  if (entry.status !== undefined) {
    todo.status = entry.status;
  }
  if (entry.priority !== undefined) {
    todo.priority = entry.priority;
  }
  if (entry.completed !== undefined) {
    todo.completed = entry.completed;
  }
  return todo;
};

export const agentSessionTodoPayloadListSchema = (
  options: ParseAgentSessionTodoPayloadOptions = {},
) => {
  const entrySchema = options.allowStringEntries
    ? looseTodoEntrySchema
    : looseTodoRecordEntrySchema;
  return looseTodoEntryListSchema.transform((entries) =>
    entries.flatMap((entry, index) => {
      const parsed = entrySchema.safeParse(entry);
      if (!parsed.success) {
        return [];
      }
      const normalized = normalizeLooseTodoEntry(parsed.data, `todo:${index}`);
      return normalized === null ? [] : [normalized];
    }),
  );
};
