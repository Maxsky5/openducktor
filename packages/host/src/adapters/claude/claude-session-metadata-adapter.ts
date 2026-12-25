import { isAbsolute } from "node:path";
import { Effect } from "effect";
import { errorMessage, HostOperationError } from "../../effect/host-errors";
import type {
  ClaudeSessionMetadataPort,
  ClaudeWorkingDirectoryRead,
} from "../../ports/claude-session-metadata-port";
import { readClaudeTranscriptWorkingDirectory } from "./claude-transcript-directory";
import { listClaudeSessionTranscripts } from "./claude-transcript-reader";

const OPERATION = "claude.session.metadata.readWorkingDirectory";

/** The working directory of a session transcript, or `null` before its first message. */
const readSessionWorkingDirectory = (
  externalSessionId: string,
  transcript: string,
): Effect.Effect<string | null, HostOperationError> =>
  Effect.gen(function* () {
    const { directory, hasMessages } = yield* readClaudeTranscriptWorkingDirectory(transcript).pipe(
      Effect.mapError(
        (cause) =>
          new HostOperationError({
            operation: OPERATION,
            message: `Cannot read the transcript of Claude session '${externalSessionId}': ${errorMessage(cause)}. Check access to the Claude folder, then retry.`,
            cause,
          }),
      ),
    );
    if (directory === null && !hasMessages) return null;
    if (directory === null || !isAbsolute(directory)) {
      return yield* new HostOperationError({
        operation: OPERATION,
        message: `Claude session '${externalSessionId}' has no absolute working directory in its native transcript. Open the session in Claude Code and check its saved directory, then retry.`,
      });
    }
    return directory;
  });

const readWorkingDirectory = (
  externalSessionId: string,
  transcripts: readonly string[],
): Effect.Effect<ClaudeWorkingDirectoryRead> => {
  const [transcript] = transcripts;
  // Without a transcript, Claude keeps no history that needs a directory.
  if (transcript === undefined) return Effect.succeed({ kind: "read", directory: null });
  if (transcripts.length > 1)
    return Effect.succeed({
      kind: "failed",
      error: new HostOperationError({
        operation: OPERATION,
        message: `Multiple Claude transcripts have session ID '${externalSessionId}'. Remove the duplicate native transcript, then retry.`,
      }),
    });
  return readSessionWorkingDirectory(externalSessionId, transcript).pipe(
    Effect.match({
      onSuccess: (directory) => ({ kind: "read", directory }),
      onFailure: (error) => ({ kind: "failed", error }),
    }),
  );
};

const METADATA_READ_CONCURRENCY = 8;

/** Reads native Claude metadata from the Claude folder of the environment that runs Claude. */
export const createClaudeSessionMetadataAdapter = (
  readEnv: () => NodeJS.ProcessEnv,
): ClaudeSessionMetadataPort => ({
  readWorkingDirectories: (externalSessionIds) =>
    Effect.gen(function* () {
      if (externalSessionIds.length === 0) return new Map<string, ClaudeWorkingDirectoryRead>();
      const env = readEnv();
      const transcripts = yield* Effect.tryPromise({
        try: () => listClaudeSessionTranscripts(env),
        catch: (cause) =>
          new HostOperationError({
            operation: OPERATION,
            message: `Cannot list the Claude transcripts: ${errorMessage(cause)}. Check access to the Claude folder, then retry.`,
            cause,
          }),
      });
      const entries = yield* Effect.forEach(
        new Set(externalSessionIds),
        (externalSessionId) =>
          readWorkingDirectory(externalSessionId, transcripts.get(externalSessionId) ?? []).pipe(
            Effect.map((read) => [externalSessionId, read] as const),
          ),
        { concurrency: METADATA_READ_CONCURRENCY },
      );
      return new Map(entries);
    }),
});
