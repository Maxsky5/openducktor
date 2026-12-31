/** The control points of `--motion-ease-out` in the desktop `motion.css`, for motion that JavaScript starts. */
export const MOTION_EASE_OUT_POINTS = [0.22, 1, 0.36, 1] as const;

// The motion of the session list of the sidebar, in seconds. Desktop, mobile, and the product scenes share these times.
// Each move eases on --motion-ease-out.
export const SESSION_LIST_MOTION = {
  /** A row or a group header moves to its new place. */
  move: 0.32,
  /** A new row fades in after this delay, when the rows after it have made most of its space. */
  enterDelay: 0.1,
  /** A new row fades in. */
  enter: 0.22,
  /** A row that comes back while it leaves shows again. */
  reshow: 0.1,
  /** A row or a group that leaves fades out behind the rows that move into its place. */
  exit: 0.14,
} as const;
