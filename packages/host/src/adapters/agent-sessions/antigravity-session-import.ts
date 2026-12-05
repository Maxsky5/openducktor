import type { SessionInfo } from "@agentclientprotocol/sdk/unstable";
import type {
  AgentSessionLiveRef,
  RuntimeSessionScope,
  WorkspaceSessionExternal,
} from "@openducktor/contracts";
import type { AgentModelSelection } from "@openducktor/core";
import { Effect } from "effect";
import { redactError, type SecretRedactor } from "../../domain/runtimes/secret-redaction";
import { type HostError, toHostOperationError } from "../../effect/host-errors";
import type { AgentSessionRuntimeAdapterPort } from "../../ports/agent-session-live-adapter-port";
import type { AntigravityAgentConnection } from "../antigravity/antigravity-agent-connection";
import { listAntigravitySessions } from "../antigravity/antigravity-native-sessions";

const IMPORT_BATCH_SIZE = 100;

export type AntigravityReattachRequest = AgentSessionLiveRef & {
  readonly sessionScope: RuntimeSessionScope;
  readonly systemPrompt?: string | undefined;
  readonly model?: AgentModelSelection | undefined;
};

const toImportBatches = (sessions: SessionInfo[]): WorkspaceSessionExternal[][] => {
  const batches: WorkspaceSessionExternal[][] = [];
  for (let index = 0; index < sessions.length; index += IMPORT_BATCH_SIZE) {
    batches.push(
      sessions.slice(index, index + IMPORT_BATCH_SIZE).map((session) => ({
        externalSessionId: session.sessionId,
        runtimeKind: "antigravity",
        workingDirectory: session.cwd,
        title: session.title ?? null,
        updatedAt: session.updatedAt ? Date.parse(session.updatedAt) : null,
      })),
    );
  }
  return batches;
};

export const createAntigravitySessionImportAdapter = ({
  connection,
  readNativeSession,
  reattach,
  redact = (text) => text,
}: {
  connection: AntigravityAgentConnection;
  readNativeSession: (
    ref: AgentSessionLiveRef,
    operation: string,
  ) => Effect.Effect<SessionInfo | null, HostError>;
  reattach: (
    input: AntigravityReattachRequest,
    operation: string,
  ) => Effect.Effect<void, HostError>;
  redact?: SecretRedactor | undefined;
}): AgentSessionRuntimeAdapterPort["sessionImport"] => ({
  scanSessions: () => {
    let batches: WorkspaceSessionExternal[][] | null = null;
    return {
      next: () =>
        Effect.gen(function* () {
          batches ??= toImportBatches(
            yield* Effect.tryPromise({
              try: () => listAntigravitySessions(connection),
              catch: (cause) =>
                toHostOperationError(redactError(cause, redact), "sessionImport.scanSessions"),
            }),
          );
          const batch = batches.shift();
          return batch
            ? ({ done: false, value: batch } as const)
            : ({ done: true, value: undefined } as const);
        }),
    };
  },
  inspectSession: (request) =>
    readNativeSession(request, "sessionImport.inspectSession").pipe(
      Effect.map((entry) => ({
        metadata: {
          externalSessionId: request.externalSessionId,
          runtimeKind: "antigravity",
          workingDirectory: request.workingDirectory,
          title: entry?.title ?? null,
          updatedAt: entry?.updatedAt ? Date.parse(entry.updatedAt) : null,
        },
        // `session/list` reports no model, so the session keeps its native model.
        selectedModel: null,
        attach: reattach(request, "sessionImport.attach"),
      })),
    ),
});
