import type { HostSessionOwner } from "../host-session/host-session-owner";

/**
 * Runs a demo reset or exit, and acknowledges the unmount of the demo tree as the connection tree
 * does, with `failure` as its cleanup result.
 */
export const releaseDemoTree = async (
  owner: HostSessionOwner,
  run: () => Promise<void>,
  failure?: Error,
): Promise<void> => {
  const state = owner.getState();
  if (state.status !== "active" || state.session.kind !== "demo")
    throw new Error("The owner shows no demo.");
  const { sessionKey } = state.session;
  const stop = owner.subscribe(() => {
    if (owner.getState().status !== "switching") return;
    stop();
    queueMicrotask(() => owner.acknowledgeDemoTreeRelease(sessionKey, failure));
  });
  await run();
};
