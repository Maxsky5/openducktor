/** The colors of a full-width notice strip. `error` is a failure, `warning` needs attention, and `muted` informs. */
export const NOTICE_TONES = {
  error: "bg-destructive/10 text-destructive",
  warning: "bg-warning-surface text-warning-surface-foreground",
  muted: "bg-muted text-muted-foreground",
} as const;

export type NoticeTone = keyof typeof NOTICE_TONES;
