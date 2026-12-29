const pad = (value: number, length = 2): string => String(value).padStart(length, "0");

/** The local time of a log line with its offset from UTC, such as `2026-01-02T03:04:05.006+01:00`. */
export const formatLogTimestamp = (date: Date): string => {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absoluteMinutes = Math.abs(offsetMinutes);
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  const offset = `${sign}${pad(Math.floor(absoluteMinutes / 60))}:${pad(absoluteMinutes % 60)}`;
  return `${day}T${time}.${pad(date.getMilliseconds(), 3)}${offset}`;
};

/** `NO_COLOR` wins over `FORCE_COLOR`. Without them, only a terminal gets colors. */
export const logStreamSupportsColor = (
  environment: NodeJS.ProcessEnv,
  stream: { readonly isTTY?: boolean },
): boolean => {
  if (environment.NO_COLOR !== undefined) {
    return false;
  }
  const forceColor = environment.FORCE_COLOR?.trim();
  return (
    (forceColor !== undefined && forceColor !== "" && forceColor !== "0") || stream.isTTY === true
  );
};
