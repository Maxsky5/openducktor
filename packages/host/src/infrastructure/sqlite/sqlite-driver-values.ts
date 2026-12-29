import { z } from "zod";

export type SqliteValue = bigint | number | string | null | Uint8Array;
export type SqliteValueRow = SqliteValue[];

export const sqliteValueSchema: z.ZodType<SqliteValue> = z.compile(
  z.union([z.string(), z.number(), z.null(), z.bigint(), z.instanceof(Uint8Array)]),
);

export const sqliteValueRowSchema: z.ZodType<SqliteValueRow> = z.compile(
  z.array(sqliteValueSchema),
);

export const sqliteRunResultSchema = z.compile(
  z.object({
    changes: z.union([z.number(), z.bigint()]),
    lastInsertRowid: z.union([z.number(), z.bigint()]),
  }),
);

export type SqliteRunResult = z.output<typeof sqliteRunResultSchema>;
