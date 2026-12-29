/** Runs every cleanup in order, also after a failure, and then throws all failures together. */
export const releaseCodexRuntimeState = (
  runtimeId: string,
  cleanups: Record<string, () => void>,
): void => {
  const failures: Array<{ label: string; cause: unknown }> = [];
  for (const [label, cleanup] of Object.entries(cleanups)) {
    try {
      cleanup();
    } catch (cause) {
      failures.push({ label, cause });
    }
  }

  if (failures.length === 0) {
    return;
  }

  const details = failures
    .map(({ label, cause }) => `${label}: ${cause instanceof Error ? cause.message : cause}`)
    .join("\n");
  throw new AggregateError(
    failures.map(({ cause }) => cause),
    `Failed to release Codex runtime '${runtimeId}':\n${details}`,
  );
};
