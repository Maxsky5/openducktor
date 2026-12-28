import { Effect } from "effect";
import { HostInvariantError } from "../../effect/host-errors";
import type {
  AgentSessionAuthorizedRoot,
  AgentSessionLiveRef,
  RunnerWorkspaceRef,
  RuntimeSessionScope,
  SubagentBinding,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { isInRunnerWorkspace } from "./runner-workspace-scope";
import type { AgentSessionLiveRegistration } from "../../ports/agent-session-live-adapter-port";

type SessionActivation = {
  scope: RuntimeSessionScope;
  binding: SubagentBinding;
  profileId: string;
};

/** Native creation binds a root before publication and durable ownership save. */
export const createStartedSessionRoots = () => {
  // A restored root also has an activation, even if it did not start on this runner.
  const active = new Map<string, SessionActivation>();
  const entries = new Map<
    string,
    { binding: AgentSessionLiveRegistration; root: AgentSessionAuthorizedRoot; mayName: boolean }
  >();
  const read = (scope: RunnerWorkspaceRef) =>
    [...entries.values()]
      .filter((entry) => isInRunnerWorkspace(entry.root, scope))
      .map((entry) => entry.root);
  return {
    read,
    activations: {
      get: (ref: AgentSessionLiveRef) => active.get(agentSessionRefKey(ref)),
      set: (ref: AgentSessionLiveRef, session: SessionActivation) => {
        active.set(agentSessionRefKey(ref), session);
      },
    },
    mayNameWorkspaceSession: (ref: AgentSessionLiveRef) =>
      entries.get(agentSessionRefKey(ref))?.mayName === true,
    excludeHandoff: (ref: AgentSessionLiveRef) => {
      const entry = entries.get(agentSessionRefKey(ref));
      if (entry) entry.mayName = false;
    },
    identifyStart: (ref: AgentSessionLiveRef, sideChat: AgentSessionAuthorizedRoot["sideChat"]) =>
      Effect.gen(function* () {
        const entry = entries.get(agentSessionRefKey(ref));
        if (!sideChat) {
          if (entry) entry.mayName = entry.root.sessionScope.kind === "repository";
          return;
        }
        if (!entry)
          return yield* new HostInvariantError({
            invariant: "sideChat.admittedRoot",
            message:
              "The runtime did not admit its new side chat. Check its history before starting another chat.",
          });
        entry.root = { ...entry.root, sideChat };
      }),
    accept: (binding: AgentSessionLiveRegistration, root: AgentSessionAuthorizedRoot) => {
      entries.set(agentSessionRefKey(root), { binding, root, mayName: false });
    },
    merge: (saved: AgentSessionAuthorizedRoot[], scope: RunnerWorkspaceRef) => {
      const keys = new Set(saved.map(agentSessionRefKey));
      return [...saved, ...read(scope).filter((root) => !keys.has(agentSessionRefKey(root)))];
    },
    releaseRuntime: (binding: AgentSessionLiveRegistration) => {
      for (const [key, entry] of entries) if (entry.binding === binding) entries.delete(key);
      // The registry has one live adapter per profile.
      for (const [key, session] of active)
        if (session.profileId === binding.runtimeProfileId) active.delete(key);
    },
    releaseSession: (ref: AgentSessionLiveRef) => {
      const key = agentSessionRefKey(ref);
      active.delete(key);
      entries.delete(key);
    },
  };
};
