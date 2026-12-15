import type {
  AgentSessionAuthorizedRoot,
  AgentSessionLiveRef,
  AgentSessionScope,
  RuntimeSessionScope,
} from "@openducktor/contracts";

/**
 * The scope that a command sends to the runtime of a session of `root`. The saved root owns a
 * Workspace Session scope, so a client scope never sets or removes its built-in role. The
 * requested runtime title stays. A workflow scope stays as requested, because the root check or
 * the task fork rules already checked it.
 */
export const savedRootScope = (
  requested: AgentSessionScope,
  root: AgentSessionAuthorizedRoot,
): RuntimeSessionScope => {
  const saved = root.sessionScope;
  if (saved.subagent) return saved;
  if (saved.kind !== "repository") return requested;
  return requested.kind === "repository" && requested.title !== undefined
    ? { ...saved, title: requested.title }
    : saved;
};

/** Gives a session ref the scope of its saved root. A client scope never reaches a runtime. */
export const withSavedRootScope = <
  Input extends AgentSessionLiveRef & {
    sessionScope?: RuntimeSessionScope | undefined;
  },
>(
  input: Input,
  root: AgentSessionAuthorizedRoot,
): Input =>
  input.sessionScope === undefined
    ? input
    : { ...input, sessionScope: savedRootScope(input.sessionScope, root) };
