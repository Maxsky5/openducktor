import type {
  AgentSessionAuthorizedRoot,
  AgentSessionLiveRef,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { isInRunnerWorkspace } from "./runner-workspace-scope";
import type { AgentSessionLiveRegistration } from "../../ports/agent-session-live-adapter-port";

/** Native creation binds a root before publication and durable ownership save. */
export const createStartedSessionRoots = () => {
  const entries = new Map<
    string,
    { binding: AgentSessionLiveRegistration; root: AgentSessionAuthorizedRoot }
  >();
  const read = (scope: RunnerWorkspaceRef) =>
    [...entries.values()]
      .filter((entry) => isInRunnerWorkspace(entry.root, scope))
      .map((entry) => entry.root);
  return {
    read,
    accept: (binding: AgentSessionLiveRegistration, root: AgentSessionAuthorizedRoot) => {
      entries.set(agentSessionRefKey(root), { binding, root });
    },
    merge: (saved: AgentSessionAuthorizedRoot[], scope: RunnerWorkspaceRef) => {
      const keys = new Set(saved.map(agentSessionRefKey));
      return [...saved, ...read(scope).filter((root) => !keys.has(agentSessionRefKey(root)))];
    },
    releaseRuntime: (binding: AgentSessionLiveRegistration) => {
      for (const [key, entry] of entries) if (entry.binding === binding) entries.delete(key);
    },
    releaseSession: (ref: AgentSessionLiveRef) => entries.delete(agentSessionRefKey(ref)),
  };
};
