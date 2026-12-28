import type { AgentSessionGoal, CodexAppServerThreadGoal } from "@openducktor/contracts";
import { CodexThreadStates } from "./codex-thread-states";

/** The OpenDucktor goal of a native Codex goal. */
const toAgentSessionGoal = (goal: CodexAppServerThreadGoal): AgentSessionGoal => ({
  objective: goal.objective,
  status:
    goal.status === "usageLimited" || goal.status === "budgetLimited"
      ? "limit_reached"
      : goal.status,
});

type ThreadGoalState = {
  goal: CodexAppServerThreadGoal | null;
  /** The count of goal updates, so a request can tell if an update came after it. */
  revision: number;
  /** An accepted set or resume waits for its goal update. */
  activating: boolean;
  /** Set and resume requests that Codex has not answered yet. */
  pendingActivations: number;
  /** The thread has no running turn, and Codex starts the next goal turn by itself. */
  waiting: boolean;
};

/**
 * The goal that Codex last reported for each thread, and the threads that wait for the goal turn
 * that Codex starts after a turn end.
 *
 * Codex reports the goal of a thread after each change and after each `thread/resume`, also before
 * OpenDucktor registers the resumed session. So the state keeps the goal of every thread of the
 * runtime until its session is released, and a session that registers later reads its goal.
 */
export class CodexGoalState {
  private readonly threads = new CodexThreadStates<ThreadGoalState>();

  private thread(runtimeId: string, threadId: string): ThreadGoalState {
    return this.threads.ensure(runtimeId, threadId, () => ({
      goal: null,
      revision: 0,
      activating: false,
      pendingActivations: 0,
      waiting: false,
    }));
  }

  goal(runtimeId: string, threadId: string): AgentSessionGoal | undefined {
    const goal = this.threads.get(runtimeId, threadId)?.goal;
    return goal ? toAgentSessionGoal(goal) : undefined;
  }

  /** Codex starts another goal turn after each turn end while the goal is active. */
  isActive(runtimeId: string, threadId: string): boolean {
    return this.threads.get(runtimeId, threadId)?.goal?.status === "active";
  }

  /**
   * The goal is active, or a set or resume can make it active: Codex has not answered the request,
   * or its goal update has not arrived. Stop pauses the goal in each case.
   */
  mayBeActive(runtimeId: string, threadId: string): boolean {
    const state = this.threads.get(runtimeId, threadId);
    return (
      this.isActive(runtimeId, threadId) ||
      state?.activating === true ||
      (state?.pendingActivations ?? 0) > 0
    );
  }

  /** Records a set or resume request until Codex answers it. Call the result when it answers. */
  beginActivation(runtimeId: string, threadId: string): () => void {
    const state = this.thread(runtimeId, threadId);
    state.pendingActivations += 1;
    return () => {
      state.pendingActivations -= 1;
    };
  }

  revision(runtimeId: string, threadId: string): number {
    return this.threads.get(runtimeId, threadId)?.revision ?? 0;
  }

  /**
   * Records an accepted set or resume. When a goal update came after the request, that update is
   * the current state, so the result is whether the goal is active.
   */
  acceptActivation(runtimeId: string, threadId: string, revisionBefore: number): boolean {
    const state = this.thread(runtimeId, threadId);
    if (state.revision !== revisionBefore) return state.goal?.status === "active";
    state.activating = true;
    return true;
  }

  /** Applies a native goal update. `null` clears the goal. */
  apply(runtimeId: string, threadId: string, goal: CodexAppServerThreadGoal | null): void {
    const state = this.thread(runtimeId, threadId);
    state.goal = goal;
    state.revision += 1;
    state.activating = false;
  }

  isWaitingForGoalTurn(runtimeId: string, threadId: string): boolean {
    return this.threads.get(runtimeId, threadId)?.waiting === true;
  }

  waitForGoalTurn(runtimeId: string, threadId: string): void {
    this.thread(runtimeId, threadId).waiting = true;
  }

  /** Returns true when the thread waited for a goal turn. */
  stopWaiting(runtimeId: string, threadId: string): boolean {
    const state = this.threads.get(runtimeId, threadId);
    if (!state?.waiting) return false;
    state.waiting = false;
    return true;
  }

  /** Forgets a released session. A later resume makes Codex report its goal again. */
  forgetThread(runtimeId: string, threadId: string): void {
    this.threads.delete(runtimeId, threadId);
  }

  clearRuntime(runtimeId: string): void {
    this.threads.clearRuntime(runtimeId);
  }
}
