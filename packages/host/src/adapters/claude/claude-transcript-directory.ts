import type { AgentRuntimeQueryError } from "@openducktor/core";
import { Effect } from "effect";
import { z } from "zod";
import { errorMessage, HostOperationError } from "../../effect/host-errors";
import { scanClaudeTranscript } from "./claude-transcript-file";

/** The fields of a transcript record that tell its session and working directory. */
export const scopeMetadataSchema = z.object({
  type: z.string().optional(),
  sessionId: z.string().optional(),
  cwd: z.string().optional(),
  relocatedCwd: z.string().optional(),
});

/** Claude appends its `relocated` record again near the end of a transcript. */
const RELOCATED_TAIL_BYTES = 64 * 1024;

/**
 * `not_started` is a transcript without a message: Claude writes metadata records without a `cwd`
 * before the first message. `missing` is a transcript that has messages but no directory.
 */
type ClaudeTranscriptDirectory =
  | { kind: "found"; directory: string }
  | { kind: "not_started" }
  | { kind: "missing" };

/**
 * The working directory of a root transcript: the last `relocated` directory at the end of the
 * file, else the `cwd` of its first record that has one.
 * The SDK `getSessionInfo` looks for that `cwd` in the first 64 KB only, so it finds none when the
 * first prompt has a large image.
 */
export const readClaudeTranscriptWorkingDirectory = (
  path: string,
): Effect.Effect<ClaudeTranscriptDirectory, HostOperationError | AgentRuntimeQueryError> =>
  Effect.gen(function* () {
    let cwd: string | undefined;
    let hasMessages = false;
    const scan = (
      consume: (record: z.infer<typeof scopeMetadataSchema>) => void,
      range: { tailBytes: number } | { stopWhen: () => boolean },
    ) =>
      scanClaudeTranscript(
        path,
        (record) =>
          Effect.try({
            try: () => consume(scopeMetadataSchema.parse(record)),
            catch: (cause) =>
              new HostOperationError({
                operation: "claude.transcript.validateDirectory",
                message: `Cannot validate the directory fields of Claude transcript '${path}': ${errorMessage(cause)}`,
                cause,
              }),
          }),
        { mode: "scope", range },
      );
    yield* scan(
      (record) => {
        if (record.type === "relocated" && record.relocatedCwd !== undefined)
          cwd = record.relocatedCwd;
      },
      { tailBytes: RELOCATED_TAIL_BYTES },
    );
    if (cwd === undefined)
      yield* scan(
        (record) => {
          if (record.type === "user" || record.type === "assistant") hasMessages = true;
          if (record.cwd !== undefined) cwd = record.cwd;
        },
        { stopWhen: () => cwd !== undefined },
      );
    if (cwd !== undefined) return { kind: "found", directory: cwd };
    return { kind: hasMessages ? "missing" : "not_started" };
  });
