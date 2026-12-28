export const formatAgentDuration = (durationMs: number): string => {
  if (durationMs < 1_000) {
    return `${Math.max(1, Math.round(durationMs))}ms`;
  }
  if (durationMs < 10_000) {
    return `${(durationMs / 1_000).toFixed(1)}s`;
  }

  const totalSeconds = Math.round(durationMs / 1_000);
  const part = (value: number, unit: string): string => (value > 0 ? `${value}${unit}` : "");
  return (
    part(Math.floor(totalSeconds / 3_600), "h") +
    part(Math.floor((totalSeconds % 3_600) / 60), "m") +
    part(totalSeconds % 60, "s")
  );
};

/** The separator label after a finished turn. */
export const formatTurnDurationLabel = (durationMs: number): string =>
  `Worked for ${formatAgentDuration(durationMs)}`;
