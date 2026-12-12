import { Effect } from "effect";
import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import type { AgentSessionSummary } from "@openducktor/core";
import type { HostError } from "../../effect/host-errors";
import type { ClaudeAgentSdkService } from "../../application/runtimes/claude-agent-sdk-service";
import type { ClaudeSdkHelpers } from "../claude/claude-sdk-helper-client";
import { listClaudeSessionMetadata } from "../claude/claude-session-metadata";
import { runnerWorkspaceScopeOf } from "../../application/agent-sessions/runner-workspace-scope";
import { createRuntimeSessionImportAdapter } from "./runtime-session-import-adapter";
export const createClaudeSessionImportAdapter = (
  service: Pick<ClaudeAgentSdkService, "inspectSessionForImport">,
  runtimeId: string,
  /** Retains the attached summary under the workspace checkout of the import request. */
  publish: (
    scope: RunnerWorkspaceRef,
    attach: () => Effect.Effect<AgentSessionSummary, HostError>,
  ) => Effect.Effect<unknown, HostError>,
  sdkHelpers?: Pick<ClaudeSdkHelpers, "listSessions">,
) =>
  createRuntimeSessionImportAdapter({
    scanSessions: async function* ({ signal }) {
      yield await listClaudeSessionMetadata(signal, sdkHelpers);
    },
    inspectSession: async (input) => {
      const handle = await Effect.runPromise(service.inspectSessionForImport(input, runtimeId));
      return {
        metadata: handle.metadata,
        selectedModel: handle.selectedModel,
        attach: () =>
          Effect.runPromise(publish(runnerWorkspaceScopeOf(input), () => handle.attach)).then(
            () => undefined,
          ),
      };
    },
  });
