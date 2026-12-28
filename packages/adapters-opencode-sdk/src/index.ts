export { OpencodeSdkAdapter } from "./opencode-sdk-adapter";
export type {
  OpenCodeAgentAssets,
  OpenCodeAssetAgent,
  OpenCodeAssetSkill,
  OpenCodeConfigSource,
  OpenCodePolicyRule,
  OpenCodeAssetMcpServer,
} from "./opencode-agent-assets";
export { createPrepareOpencodeSessionRuntime } from "./opencode-session-runtime";
export { OPENCODE_WORKFLOW_DESIGNER_MINIMUM_VERSION } from "./opencode-mcp-bridge";
export type {
  OpencodeNativeApprovalReply,
  OpencodeNativeQuestionReply,
  OpencodeSessionRuntimeConnection,
  PreparedOpencodeSessionRuntime,
  PrepareOpencodeSessionRuntime,
} from "./opencode-session-runtime";
export type {
  OpencodeRefreshTurn,
  OpencodeRuntimeSnapshotFailure,
  OpencodeRuntimeSnapshotRead,
  OpencodeRuntimeSnapshotSource,
} from "./live-session-snapshots";
export type {
  OpencodeSessionContextUsage,
  OpencodeSessionRuntimeSignal,
} from "./opencode-session-runtime-signals";
export type {
  OpenCodeRuntimeConnection,
  ReadOpencodeDirectory,
  OpencodeStreamEventLog,
} from "./types";
export { assertOpenCodeV2Connection, OpenCodeOperationError } from "./opencode-client";
import { createOpenCodeClient, createOpenCodeRequester } from "./opencode-client";
import { readPreviewModelCatalog } from "./opencode-catalog";
import type { OpenCodeRuntimeConnection } from "./types";
export const loadOpencodeModelCatalogFromConnection = (
  directory: string,
  connection: OpenCodeRuntimeConnection,
  signal?: AbortSignal,
) => {
  const requester = createOpenCodeRequester(
    createOpenCodeClient(connection, signal),
    connection.redact,
  );
  return readPreviewModelCatalog(requester.client, directory, signal).catch((cause: unknown) => {
    throw requester.redactError(cause);
  });
};

export { createOpenCodeRuntimeProbes } from "./opencode-runtime-probes";
export { createOpenCodeMessageId, matchesOpenCodeMessageId } from "./opencode-message-id";
export {
  findOpenCodeMcpNamespaceConflict,
  formatOpenCodeMcpNamespaceConflictReason,
  opencodeMcpNamespace,
} from "./opencode-permissions";
export { mapOpenCodeMcpStatus } from "./opencode-session-mcp";
