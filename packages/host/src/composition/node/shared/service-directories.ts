import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import {
  HostValidationError,
  isPathNotFoundError,
  toHostOperationError,
} from "../../../effect/host-errors";

export const existsInRoot = (root: string, name: string) =>
  Effect.tryPromise({
    try: () => lstat(join(root, name)),
    catch: (cause) => toHostOperationError(cause, "host.checkDirectory"),
  }).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      isPathNotFoundError(error.cause) ? Effect.succeed(false) : Effect.fail(error),
    ),
  );

/** Check the directory before opening SQLite, which creates the database if it is missing. */
export const checkServerDirectory = (root: string) =>
  Effect.gen(function* () {
    if (yield* existsInRoot(root, "database.sqlite")) return;
    if (yield* existsInRoot(root, "runner.sqlite"))
      return yield* new HostValidationError({
        field: "config-dir",
        message:
          "This directory has only a runner store. Select a server directory or restore the matching database.sqlite backup.",
      });
  });

export const checkRunnerDirectory = (root: string) =>
  Effect.gen(function* () {
    if (
      (yield* existsInRoot(root, "database.sqlite")) ||
      (yield* existsInRoot(root, "config.json"))
    )
      return yield* new HostValidationError({
        field: "config-dir",
        message:
          "This directory belongs to a server or desktop host. Use a separate runner profile or configuration directory.",
      });
  });
