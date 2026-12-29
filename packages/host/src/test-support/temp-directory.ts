import { rm } from "node:fs/promises";
import { Effect } from "effect";
import { retryWhilePathIsHeld } from "../adapters/filesystem/held-path-retry";

export const removeTestDirectory = (path: string): Promise<void> =>
  Effect.runPromise(
    retryWhilePathIsHeld(
      Effect.tryPromise({
        try: () => rm(path, { recursive: true, force: true }),
        catch: (cause) => cause,
      }),
    ),
  );
