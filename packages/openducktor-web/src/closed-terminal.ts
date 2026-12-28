/** True for a write after the terminal closed. No reader can get that output, so it is no failure. */
export const isClosedTerminalError = (error: NodeJS.ErrnoException): boolean =>
  error.code === "EIO";
