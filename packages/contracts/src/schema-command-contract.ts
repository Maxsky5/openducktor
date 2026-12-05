import type { z } from "zod";

export type SchemaCommandContract<Input = unknown, Response = unknown> = {
  command: string;
  inputSchema: z.ZodType<Input>;
  responseSchema: z.ZodType<Response>;
};
