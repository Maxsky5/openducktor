/** Waits for the next turn of the event loop, so the host can do other work first. */
export const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
