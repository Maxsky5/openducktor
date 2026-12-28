import { lstat, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { AgentRuntimeQueryError, type LoadAgentSessionHistoryInput } from "@openducktor/core";
import { Effect } from "effect";
import { z } from "zod";
import { resolveClaudeConfigDirectory } from "../../domain/runtimes/runtime-directories";
import { type HostOperationError, toHostOperationError } from "../../effect/host-errors";
import {
  createDefaultGitRunner,
  type GitCommandRunner,
} from "../../infrastructure/git/git-command-runner";
import type { CreateClaudeAgentSdkServiceInput } from "./claude-agent-sdk-types";
import type { ClaudeSdkHelpers } from "./claude-sdk-helper-client";
import { verifyClaudeTranscriptScope } from "./claude-transcript-scope";
import { scopeMetadataSchema } from "./claude-transcript-directory";
import type { ClaudeProtocolObject } from "./claude-agent-sdk-ingress-schemas";
import {
  claudeSubagentAgentId,
  parseClaudeTranscriptTarget,
} from "./claude-agent-sdk-subagent-transcripts";
import { isPlainHostOperationError, sourceError } from "./claude-transcript-error";
import { hasErrorCode } from "../filesystem/filesystem-error-code";
import {
  CLAUDE_TRANSCRIPT_MISSING_MESSAGE,
  readClaudeTranscriptFingerprint,
  scanClaudeTranscript,
  scanClaudeTranscriptBatches,
} from "./claude-transcript-file";
import {
  readClaudeTranscriptOrderMetadata,
  selectClaudeTranscriptEntries,
  type ClaudeTranscriptOrderMetadata,
} from "./claude-transcript-order";
import { createClaudeTranscriptQueuedCommands } from "./claude-transcript-queued-commands";

export { CLAUDE_TRANSCRIPT_MISSING_MESSAGE } from "./claude-transcript-file";

type ClaudeTranscriptReaderOptions = {
  processEnv?: NodeJS.ProcessEnv;
  gitRunner?: GitCommandRunner;
  sdkHelpers?: Pick<ClaudeSdkHelpers, "getSessionInfo">;
};

type RecordValue = ClaudeProtocolObject;
export type ClaudeTranscriptReadFailure = HostOperationError | AgentRuntimeQueryError;
type ReadFailure = ClaudeTranscriptReadFailure;

const isReadFailure = (cause: unknown): cause is ReadFailure =>
  cause instanceof AgentRuntimeQueryError || isPlainHostOperationError(cause);

export type ClaudeTranscriptReadResult = {
  readonly messages: readonly RecordValue[];
  readonly source: ClaudeTranscriptSource;
};

export type ClaudeTranscriptReader = {
  read(
    input: LoadAgentSessionHistoryInput,
  ): Effect.Effect<ClaudeTranscriptReadResult, ClaudeTranscriptReadFailure>;
};

const missingTranscript = (): AgentRuntimeQueryError =>
  new AgentRuntimeQueryError("request_failed", CLAUDE_TRANSCRIPT_MISSING_MESSAGE);

const findTranscripts = async (
  directory: string,
  matches: (filename: string) => boolean,
  recursive: boolean,
): Promise<string[]> => {
  const visit = async (path: string): Promise<string[]> => {
    if (!(await lstat(path)).isDirectory())
      throw new Error("The transcript directory must be a regular directory, not a symbolic link.");
    const found: string[] = [];
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isFile() && matches(entry.name)) found.push(join(path, entry.name));
      else if (recursive && entry.isDirectory())
        found.push(...(await visit(join(path, entry.name))));
    }
    return found;
  };
  return visit(directory);
};

/** Claude can remove a folder or a file at any time. A missing path has no transcripts. */
const emptyWhenMissing = async (find: () => Promise<string[]>): Promise<string[]> => {
  try {
    return await find();
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT")) return [];
    throw cause;
  }
};

/** The Claude folder that a Claude process with this environment uses. */
const claudeConfigDirectory = (environment: NodeJS.ProcessEnv) =>
  resolve(resolveClaudeConfigDirectory(environment, homedir(), join)).normalize("NFC");

/** Finds root transcripts in each project folder of the Claude folder. */
const findRootTranscripts = (
  environment: NodeJS.ProcessEnv,
  findInFolder: (folder: string) => Promise<string[]>,
): Promise<string[]> =>
  emptyWhenMissing(async () => {
    const projects = join(claudeConfigDirectory(environment), "projects");
    const folders = (await readdir(projects, { withFileTypes: true })).filter((entry) =>
      entry.isDirectory(),
    );
    // Project folders are independent, so they are read at once. The result keeps folder order.
    const found = await Promise.all(
      folders.map((entry) => emptyWhenMissing(() => findInFolder(join(projects, entry.name)))),
    );
    return found.flat();
  });

/** The one root transcript of a Claude session, or `null` when Claude has not written it yet. */
export const singleClaudeRootTranscript = (roots: readonly string[]): string | null => {
  if (roots.length > 1)
    throw new AgentRuntimeQueryError(
      "request_failed",
      "Multiple Claude transcripts have this session ID. Remove the duplicate native transcript.",
    );
  return roots[0] ?? null;
};

/**
 * Finds the root transcript of one Claude session. Claude deletes old transcripts after its
 * cleanup period, so a saved session can have none. The file name is known, so this does not list
 * the files of each project folder.
 */
export const findClaudeRootTranscript = async (
  environment: NodeJS.ProcessEnv,
  sessionId: string,
): Promise<string | null> =>
  singleClaudeRootTranscript(
    await findRootTranscripts(environment, async (folder) => {
      const path = join(folder, `${sessionId}.jsonl`);
      return (await lstat(path)).isFile() ? [path] : [];
    }),
  );

/**
 * Lists the root transcripts in the Claude folder by session ID. One scan serves the metadata
 * reads of many sessions.
 */
export const listClaudeSessionTranscripts = async (
  environment: NodeJS.ProcessEnv,
): Promise<Map<string, string[]>> => {
  const transcripts = new Map<string, string[]>();
  for (const path of await findRootTranscripts(environment, (folder) =>
    findTranscripts(folder, (filename) => filename.endsWith(".jsonl"), false),
  )) {
    const sessionId = basename(path, ".jsonl");
    transcripts.set(sessionId, [...(transcripts.get(sessionId) ?? []), path]);
  }
  return transcripts;
};

const resolveTranscriptPaths = (
  input: LoadAgentSessionHistoryInput,
  processEnv: NodeJS.ProcessEnv,
): Effect.Effect<ClaudeTranscriptSource, ReadFailure> =>
  Effect.tryPromise({
    try: async () => {
      const target = parseClaudeTranscriptTarget(input.externalSessionId);
      if (!z.uuid().safeParse(target.sessionId).success) throw missingTranscript();
      const root = await findClaudeRootTranscript(processEnv, target.sessionId);
      if (!root) throw missingTranscript();
      const agentId = claudeSubagentAgentId(input.externalSessionId);
      if (!agentId) return { root, selected: root, sessionId: target.sessionId };
      if (!/^[A-Za-z0-9_-]+$/.test(agentId)) throw missingTranscript();
      const childFilename = `agent-${agentId.replace(/^agent-/, "")}.jsonl`;
      const children = await findTranscripts(
        root.slice(0, -".jsonl".length) + "/subagents",
        (filename) => filename === childFilename,
        true,
      );
      if (children.length === 0) throw missingTranscript();
      if (children.length !== 1) {
        throw new AgentRuntimeQueryError(
          "request_failed",
          "Multiple Claude subagent transcripts have this agent ID. Remove the duplicate native transcript before loading this child.",
        );
      }
      return { root, selected: children[0]!, sessionId: target.sessionId };
    },
    catch: (cause): ReadFailure => {
      if (cause instanceof AgentRuntimeQueryError) return cause;
      if (hasErrorCode(cause, "ENOENT")) return missingTranscript();
      return sourceError("find", input.externalSessionId, cause);
    },
  });

export type ClaudeTranscriptSource = {
  readonly root: string;
  readonly selected: string;
  readonly sessionId: string;
};

const readResolvedClaudeTranscript = (
  input: LoadAgentSessionHistoryInput,
  options: Pick<ClaudeTranscriptReaderOptions, "gitRunner" | "sdkHelpers">,
  paths: ClaudeTranscriptSource,
  expectedCwd: string,
  onReadSnapshot: (path: string, before: string, after: string) => void,
  onScopeVerified: (workingDirectory: string) => void,
): Effect.Effect<ClaudeTranscriptReadResult, ReadFailure> =>
  Effect.gen(function* () {
    const isChildTranscript = paths.selected !== paths.root;
    let cwd: string | undefined;
    const scopeRecord = (record: RecordValue): void => {
      const parsed = scopeMetadataSchema.safeParse(record);
      if (!parsed.success) throw sourceError("validate scope of", paths.root, parsed.error);
      const metadata = parsed.data;
      if (metadata.sessionId !== undefined && metadata.sessionId !== paths.sessionId)
        throw new AgentRuntimeQueryError(
          "scope_mismatch",
          "The Claude transcript contains another session ID. Check the source transcript on the host.",
        );
      if (!cwd && metadata.cwd !== undefined) cwd = metadata.cwd;
      if (metadata.type === "relocated" && metadata.relocatedCwd) cwd = metadata.relocatedCwd;
    };
    const recordFailure = (cause: unknown): ReadFailure =>
      isReadFailure(cause) ? cause : sourceError("validate records in", paths.selected, cause);
    const verifyScope = (): Effect.Effect<void, ReadFailure> =>
      Effect.gen(function* () {
        if (!cwd) return yield* Effect.fail(missingTranscript());
        yield* verifyClaudeTranscriptScope({
          sessionId: paths.sessionId,
          historicalWorkingDirectory: cwd,
          workingDirectory: input.workingDirectory,
          canonicalWorkingDirectory: expectedCwd,
          gitRunner: options.gitRunner,
          sdkHelpers: options.sdkHelpers,
        });
        onScopeVerified(cwd);
      });
    if (isChildTranscript) {
      yield* scanClaudeTranscript(
        paths.root,
        (record) => Effect.try({ try: () => scopeRecord(record), catch: recordFailure }),
        {
          mode: "scope",
          onReadSnapshot: (before, after) => onReadSnapshot(paths.root, before, after),
        },
      );
      yield* verifyScope();
    }
    const records: RecordValue[] = [];
    const graph: ClaudeTranscriptOrderMetadata[] = [];
    const queuedCommands = createClaudeTranscriptQueuedCommands();
    yield* scanClaudeTranscriptBatches(
      paths.selected,
      (batch) =>
        Effect.try({
          try: () => {
            for (const record of batch) {
              if (
                isChildTranscript &&
                record.sessionId !== undefined &&
                record.sessionId !== paths.sessionId
              )
                throw new AgentRuntimeQueryError(
                  "scope_mismatch",
                  "The Claude child transcript belongs to another session. Check its source file on the host.",
                );
              if (!isChildTranscript) scopeRecord(record);
              queuedCommands.observe(record, graph.length);
              graph.push(readClaudeTranscriptOrderMetadata(record));
              records.push(record);
            }
          },
          catch: recordFailure,
        }),
      { onReadSnapshot: (before, after) => onReadSnapshot(paths.selected, before, after) },
    );
    if (!isChildTranscript) yield* verifyScope();
    const selected = selectClaudeTranscriptEntries(graph, {
      includeSidechains: isChildTranscript,
    });
    const normalizeQueuedCommand = queuedCommands.finish(selected);
    const messages: RecordValue[] = [];
    for (const [index, record] of records.entries()) {
      if (!selected.has(index)) continue;
      const message = normalizeQueuedCommand(record, index);
      if (!message) continue;
      if (
        message.type !== "user" &&
        message.type !== "assistant" &&
        message.type !== "system" &&
        message.type !== "result" &&
        message.type !== "queue-operation"
      )
        continue;
      message.session_id ??= paths.sessionId;
      message.parent_tool_use_id ??= null;
      if (message.compactMetadata !== undefined)
        message.compact_metadata ??= message.compactMetadata;
      messages.push(message);
    }
    if (messages.length === 0) return yield* Effect.fail(missingTranscript());
    return { messages, source: paths };
  });

const resolveWorkingDirectory = (
  input: LoadAgentSessionHistoryInput,
): Effect.Effect<string, HostOperationError> =>
  Effect.tryPromise({
    try: async () => {
      try {
        return await realpath(input.workingDirectory);
      } catch (cause) {
        if (
          hasErrorCode(cause, "ENOENT") &&
          input.sessionScope?.kind === "workflow" &&
          isAbsolute(input.workingDirectory)
        )
          return input.workingDirectory;
        throw cause;
      }
    },
    catch: (cause) => sourceError("resolve directory for", input.workingDirectory, cause),
  });

export type ManagedClaudeTranscriptReader = ClaudeTranscriptReader & { dispose(): void };

export const createClaudeRuntimeTranscriptReader = (
  input: Pick<CreateClaudeAgentSdkServiceInput, "processEnv" | "toolDiscovery" | "sdkHelpers">,
): ManagedClaudeTranscriptReader => {
  const readerOptions: ClaudeTranscriptReaderOptions = {
    processEnv: input.processEnv ?? process.env,
    gitRunner: createDefaultGitRunner(() => input.processEnv ?? process.env, {
      resolveCommand: () =>
        input.toolDiscovery
          .resolveToolPath("git")
          .pipe(
            Effect.mapError((cause) =>
              toHostOperationError(cause, "claude.transcript.resolveGitCommand"),
            ),
          ),
    }),
  };
  if (input.sdkHelpers) {
    readerOptions.sdkHelpers = input.sdkHelpers;
  }
  return createClaudeTranscriptReader(readerOptions);
};

export const createClaudeTranscriptReader = (
  options: ClaudeTranscriptReaderOptions = {},
): ManagedClaudeTranscriptReader => {
  const processEnv = { ...(options.processEnv ?? process.env) };
  let completed:
    | { key: string; result: ClaudeTranscriptReadResult; historicalWorkingDirectory: string }
    | undefined;
  let version = 0;
  return {
    read: (input) =>
      Effect.gen(function* () {
        const currentVersion = ++version;
        const paths = yield* resolveTranscriptPaths(input, processEnv);
        const expectedCwd = yield* resolveWorkingDirectory(input);
        const sourcePaths = [...new Set([paths.root, paths.selected])];
        const fingerprints = new Map<string, string>();
        for (const path of sourcePaths)
          fingerprints.set(path, yield* readClaudeTranscriptFingerprint(path));
        const key = JSON.stringify([expectedCwd, input.workingDirectory, paths, [...fingerprints]]);
        // Another read can replace `completed` during the check, so keep the matched entry.
        const matched = completed;
        if (matched?.key === key) {
          yield* verifyClaudeTranscriptScope({
            sessionId: paths.sessionId,
            historicalWorkingDirectory: matched.historicalWorkingDirectory,
            workingDirectory: input.workingDirectory,
            canonicalWorkingDirectory: expectedCwd,
            gitRunner: options.gitRunner,
            sdkHelpers: options.sdkHelpers,
          });
          return matched.result;
        }
        completed = undefined;
        let unchanged = true;
        let historicalWorkingDirectory: string | undefined;
        const result = yield* readResolvedClaudeTranscript(
          input,
          options,
          paths,
          expectedCwd,
          (path, before, after) => {
            if (before !== fingerprints.get(path) || before !== after) unchanged = false;
          },
          (directory) => {
            historicalWorkingDirectory = directory;
          },
        );
        if (unchanged && currentVersion === version && historicalWorkingDirectory)
          completed = { key, result, historicalWorkingDirectory };
        return result;
      }).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            completed = undefined;
          }),
        ),
      ),
    dispose: () => {
      completed = undefined;
    },
  };
};
