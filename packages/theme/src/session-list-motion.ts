// The motion of the session list of the sidebar, in seconds. The app moves its rows with these
// times in session-motion-scope.tsx, and the product scenes copy them in nav-list.ts.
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
  /** A row or a group that leaves fades out. The rows after it then move into its place. */
  exit: 0.14,
} as const;
