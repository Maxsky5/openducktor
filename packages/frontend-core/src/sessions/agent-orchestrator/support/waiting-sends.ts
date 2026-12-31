import { agentSessionIdentityKey } from "../../../lib/agent-session-identity";
import type { AgentSessionIdentity } from "../../../types/agent-orchestrator";

type WaitingSend = {
  /** The send goes to a turn and not to the queue of the host. */
  isDirect: boolean;
  left: PromiseWithResolvers<void>;
  cancel: () => void;
};

/**
 * The messages of each session that the chat shows and that did not go to the host yet, for
 * example while their files upload. They go to the host in the order of the user.
 */
export type WaitingSends = {
  /**
   * Adds a send at the end. `earlier` resolves when every send before it left, and `leave` lets the
   * next ones go. `cancel` runs when the user stops the session first.
   */
  add: (
    session: AgentSessionIdentity,
    send: Pick<WaitingSend, "isDirect" | "cancel">,
  ) => { earlier: Promise<void>; leave: () => void };
  /**
   * Takes back every waiting send, so that no message starts work after a stop. Returns false when
   * no send waited.
   */
  cancelAll: (session: AgentSessionIdentity) => boolean;
  /** Resolves when the direct sends that wait now left. They keep the settings of their send. */
  directSendsLeft: (session: AgentSessionIdentity) => Promise<void>;
};

export const createWaitingSends = (): WaitingSends => {
  const sendsBySession = new Map<string, Set<WaitingSend>>();
  const sendsOf = (session: AgentSessionIdentity): WaitingSend[] => [
    ...(sendsBySession.get(agentSessionIdentityKey(session)) ?? []),
  ];
  const allLeft = async (sends: readonly WaitingSend[]): Promise<void> => {
    await Promise.all(sends.map(({ left }) => left.promise));
  };

  return {
    add: (session, { isDirect, cancel }) => {
      const key = agentSessionIdentityKey(session);
      const earlier = allLeft(sendsOf(session));
      const send: WaitingSend = { isDirect, cancel, left: Promise.withResolvers() };
      const sends = sendsBySession.get(key) ?? new Set();
      sendsBySession.set(key, sends.add(send));
      const leave = (): void => {
        send.left.resolve();
        sends.delete(send);
        if (sends.size === 0 && sendsBySession.get(key) === sends) sendsBySession.delete(key);
      };
      return { earlier, leave };
    },
    cancelAll: (session) => {
      const sends = sendsOf(session);
      for (const send of sends) send.cancel();
      return sends.length > 0;
    },
    directSendsLeft: (session) => allLeft(sendsOf(session).filter(({ isDirect }) => isDirect)),
  };
};
