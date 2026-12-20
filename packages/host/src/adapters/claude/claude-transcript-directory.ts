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
 * The working directory of a root transcript, or `null` when no record has one: the last
 * `relocated` directory at the end of the file, else the `cwd` of its first record that has one.
 * The SDK `getSessionInfo` looks for that `cwd` in the first 64 KB only, so it finds none when the
 * first prompt has a large image.
 */
export const readClaudeTranscriptWorkingDirectory = (
  path: string,
): Effect.Effect<string | null, HostOperationError | AgentRuntimeQueryError> =>
  Effect.gen(function* () {
    let cwd: string | undefined;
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
          if (record.cwd !== undefined) cwd = record.cwd;
        },
        { stopWhen: () => cwd !== undefined },
      );
    return cwd ?? null;
  });
