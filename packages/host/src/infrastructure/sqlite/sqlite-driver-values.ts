import { z } from "zod";

export type SqliteValue = bigint | number | string | null | Uint8Array;
export type SqliteRow = Record<string, SqliteValue>;
export type SqliteValueRow = SqliteValue[];

export const sqliteValueSchema: z.ZodType<SqliteValue> = z.compile(
  z.union([z.string(), z.number(), z.null(), z.bigint(), z.instanceof(Uint8Array)]),
);

export const sqliteRowSchema: z.ZodType<SqliteRow> = z.compile(
  z.record(z.string(), sqliteValueSchema).refine((value) => {
    const prototype: object | null = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  }),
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
