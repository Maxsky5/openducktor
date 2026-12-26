import { Effect, type Exit } from "effect";

/** The exit of each read, by its key and in the order of the keys. */
export type TogetherReads<Key, Value, Failure> = Map<Key, Exit.Exit<Value, Failure>>;

/**
 * Runs one read for each key at the same time. It gives the exit of each read, so the caller
 * handles the results and the failures in its own order, as after a serial read.
 */
export const readTogether = <Key, Value, Failure>(
  keys: Iterable<Key>,
  read: (key: Key) => Effect.Effect<Value, Failure>,
): Effect.Effect<TogetherReads<Key, Value, Failure>> =>
  Effect.forEach(
    new Set(keys),
    (key) => Effect.exit(read(key)).pipe(Effect.map((exit) => [key, exit] as const)),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((exits) => new Map(exits)));
