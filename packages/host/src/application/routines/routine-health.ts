/** The key of work that runs once, such as a cleanup. The next pass clears its failure. */
const ONE_TIME_WORK = "work";

/**
 * Keeps the last failure of each scheduler check, and reports one of them. A failure stays until
 * its own check succeeds or is no longer needed, so a check that fails on each pass reports once.
 * The clients keep each report, so only a change goes out.
 */
export const createRoutineHealth = (report: (message: string | null) => void) => {
  const failures = new Map<string, string>();
  let reported: string | null = null;
  const reportChange = () => {
    const [message = null] = failures.values();
    if (message === reported) return;
    reported = message;
    report(message);
  };
  return {
    failed: (message: string, check: string = ONE_TIME_WORK) => {
      failures.set(check, message);
      reportChange();
    },
    succeeded: (check: string) => {
      failures.delete(check);
      reportChange();
    },
    /** A pass of the scheduler succeeded and started `checks`. */
    passed: (checks: ReadonlySet<string>) => {
      for (const check of failures.keys()) if (!checks.has(check)) failures.delete(check);
      reportChange();
    },
  };
};
