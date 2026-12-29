import { z } from "zod";
import { errorMessage, HostValidationError } from "../effect/host-errors";

export type PayloadValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | PayloadValue[]
  | { [key: string]: PayloadValue };

export const configValidationMessage = (cause: unknown, payload?: PayloadValue): string => {
  if (!(cause instanceof z.ZodError)) {
    return errorMessage(cause);
  }

  const problems = [
    ...new Set(
      cause.issues.flatMap((issue) =>
        issue.code === "unrecognized_keys"
          ? issue.keys.map((key) => `${formatPath([...issue.path, key])}: Unknown setting.`)
          : [formatIssueLine(issue, payload)],
      ),
    ),
  ];
  const lines = problems.slice(0, MAX_REPORTED_ISSUES);
  const remaining = problems.length - MAX_REPORTED_ISSUES;
  if (remaining > 0) {
    lines.push(`${remaining} more ${remaining === 1 ? "problem" : "problems"} not shown.`);
  }

  return lines.join("\n");
};

export const configValidationError = (
  cause: unknown,
  payload?: PayloadValue,
): HostValidationError =>
  new HostValidationError({
    message: configValidationMessage(cause, payload),
    cause,
  });

const MAX_REPORTED_ISSUES = 5;
const MAX_REPORTED_VALUE_LENGTH = 60;

const payloadValueSchema: z.ZodType<PayloadValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.undefined(),
    z.array(payloadValueSchema),
    z.record(z.string(), payloadValueSchema),
  ]),
);

export const toPayloadValue = <Value>(value: Value): PayloadValue | undefined => {
  const parsed = payloadValueSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

const formatIssueLine = (issue: z.core.$ZodIssue, payload?: PayloadValue): string => {
  const path = formatPath(issue.path);
  if (issue.code === "invalid_key") {
    return `${path}: ${cleanLine(issue.issues[0]?.message ?? issue.message)} (invalid key)`;
  }

  const reason = cleanLine(issue.message);
  if (payload === undefined) {
    return `${path}: ${reason}`;
  }

  return `${path}: ${reason}${formatValueHint(readPathValue(payload, issue.path))}`;
};

const cleanLine = (text: string): string => text.replace(/\s+/gu, " ").trim();

const formatPath = (path: readonly PropertyKey[]): string =>
  path.length === 0 ? "config" : path.map((segment) => String(segment)).join(".");

const readPathValue = (payload: PayloadValue, path: readonly PropertyKey[]): PayloadValue => {
  let current: PayloadValue = payload;
  for (const segment of path) {
    if (!(current instanceof Object)) {
      return undefined;
    }
    current = Array.isArray(current) ? current[Number(segment)] : current[String(segment)];
  }
  return current;
};

const formatValueHint = (value: PayloadValue): string => {
  if (value === undefined) {
    return " (missing)";
  }

  if (Array.isArray(value)) {
    return " (found array)";
  }
  if (value instanceof Object) {
    return " (found object)";
  }

  const serialized = JSON.stringify(value);
  const text =
    serialized.length > MAX_REPORTED_VALUE_LENGTH
      ? `${serialized.slice(0, MAX_REPORTED_VALUE_LENGTH)}...`
      : serialized;
  return ` (found ${text})`;
};
