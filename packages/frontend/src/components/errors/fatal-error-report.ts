import { z } from "zod";

const thrownStringSchema = z.string();

export interface FatalErrorReport {
  title: string;
  message: string;
  /** Present only when the original caught value carried a stack trace. */
  stack: string | undefined;
  componentStack?: string;
  location?: string | undefined;
  source: "boundary" | "error" | "unhandledrejection";
  /** ISO-8601 timestamp. */
  timestamp: string;
}

/**
 * Duck-type check for PromiseRejectionEvent since the constructor is not
 * available in every JS runtime (e.g. Bun).
 */
function isPromiseRejectionLike(cause: unknown): cause is Event & { reason: unknown } {
  return cause instanceof Event && cause.type === "unhandledrejection" && "reason" in cause;
}

export function buildFatalErrorReport(
  cause: unknown,
  source: FatalErrorReport["source"],
): FatalErrorReport {
  const base = { source, timestamp: new Date().toISOString() };

  if (cause instanceof ErrorEvent) {
    const inner = cause.error;
    const location = formatErrorLocation(cause);
    if (inner instanceof Error) {
      return { ...base, ...describeError(inner, "Error"), location };
    }
    return {
      ...base,
      title: "Uncaught error",
      message: cause.message || String(inner ?? cause),
      stack: undefined,
      location,
    };
  }

  if (isPromiseRejectionLike(cause)) {
    const reason = cause.reason;
    if (reason instanceof Error) {
      return { ...base, ...describeError(reason, "Unhandled rejection") };
    }
    const parsedReason = thrownStringSchema.safeParse(reason);
    return {
      ...base,
      title: "Unhandled promise rejection",
      message: parsedReason.success ? parsedReason.data : safeStringify(reason),
      stack: undefined,
    };
  }

  if (cause instanceof Error) {
    return { ...base, ...describeError(cause, "Error") };
  }

  const parsedCause = thrownStringSchema.safeParse(cause);
  if (parsedCause.success) {
    return { ...base, title: "Error", message: parsedCause.data, stack: undefined };
  }

  return { ...base, title: "Unknown error", message: safeStringify(cause), stack: undefined };
}

function describeError(error: Error, unnamedTitle: string) {
  return { title: error.name || unnamedTitle, message: error.message, stack: error.stack };
}

/** Logs the raw thrown value or event too, so that devtools can inspect the live object. */
export function logFatalError(report: FatalErrorReport, cause: unknown): void {
  console.error(
    `[AppCrashShell] Fatal error (${report.source}):`,
    report.title,
    "-",
    report.message,
    {
      source: report.source,
      timestamp: report.timestamp,
      rawValue: cause,
      ...(report.location && { location: report.location }),
      ...(report.componentStack && { componentStack: report.componentStack }),
    },
  );
}

function formatErrorLocation(event: ErrorEvent): string | undefined {
  const line = event.lineno > 0 ? event.lineno : null;
  const column = event.colno > 0 ? event.colno : null;

  if (event.filename) {
    if (line === null) {
      return event.filename;
    }
    if (column === null) {
      return `${event.filename}:${line}`;
    }
    return `${event.filename}:${line}:${column}`;
  }

  if (line === null) {
    return undefined;
  }

  if (column === null) {
    return `line ${line}`;
  }

  return `line ${line}, column ${column}`;
}

function safeStringify(cause: unknown): string {
  try {
    const json = JSON.stringify(cause);
    return json ?? String(cause);
  } catch {
    return String(cause);
  }
}
