import { parseClaudeTranscriptTarget } from "../../adapters/claude/claude-agent-sdk-subagent-transcripts";
import { createRuntimeProfileDirectoryCheck } from "../../adapters/runtimes/runtime-profile-directory-check";
import { createRuntimeProfileSecretStore } from "../../adapters/runtimes/runtime-profile-secret-store";
import { createSqliteRuntimeProfileStore } from "../../adapters/sqlite/sqlite-runtime-profiles-store";
import type { AgentSessionLiveStateService } from "../../application/agent-sessions/agent-session-live-state-service";
import {
  createSessionProfileResolver,
  type SessionProfileLookupRef,
} from "../../application/agent-sessions/session-profile-resolver";
import { createRuntimeProfileService } from "../../application/runtimes/runtime-profile-service";
import type { NodeHostSharedPorts } from "./node-shared-storage";

const normalizeClaudeTranscriptSessionRef = (
  ref: SessionProfileLookupRef,
): SessionProfileLookupRef | null => {
  if (ref.runtimeKind !== "claude") return null;
  const target = parseClaudeTranscriptTarget(ref.externalSessionId);
  return target.subpath ? { ...ref, externalSessionId: target.sessionId } : null;
};

export const createNodeRuntimeProfileComposition = (defaultPorts: NodeHostSharedPorts) => {
  const runtimeProfileStore = createSqliteRuntimeProfileStore(defaultPorts.taskDatabase);
  const runtimeProfileSecretStore = createRuntimeProfileSecretStore({
    configDir: defaultPorts.configDir.root,
  });
  const runtimeProfileService = createRuntimeProfileService({
    profileStore: runtimeProfileStore,
    secretStore: runtimeProfileSecretStore,
    readEnv: defaultPorts.readEnv,
    checkDirectory: createRuntimeProfileDirectoryCheck(),
  });

  const createSessionProfileIdResolver = (
    getLiveState: () => Pick<AgentSessionLiveStateService, "readStartedRoots">,
  ) =>
    createSessionProfileResolver({
      profileStore: runtimeProfileStore,
      readStartedRoots: (repoPath) => getLiveState().readStartedRoots(repoPath),
      normalizeSessionRef: normalizeClaudeTranscriptSessionRef,
    }).findPersistedProfileId;

  return {
    runtimeProfileStore,
    runtimeProfileSecretStore,
    runtimeProfileService,
    createSessionProfileIdResolver,
  };
};
