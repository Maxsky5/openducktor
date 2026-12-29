import type { AgentSessionLiveEnvelope } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { onTestFinished } from "bun:test";
import { createDemoSessionAdapter } from "../demo/demo-session-adapter";
import { DEMO_RUNNER_ID } from "../demo/demo-world";
import { createManualTimers } from "./manual-timers";

export const FIELDNOTES = { workspaceId: "fieldnotes" };
export const FIELDNOTES_CHECKOUT = { runnerId: DEMO_RUNNER_ID, workspaceId: "fieldnotes" };
export const FIELDNOTES_REPO = "/Users/sam/code/fieldnotes";

/** Opens the demo backend for one test. It ends with the test. */
export const openDemo = () => {
  const lifetime = new AbortController();
  onTestFinished(() => lifetime.abort());
  const manual = createManualTimers();
  const adapter = createDemoSessionAdapter(lifetime.signal, manual.timers);
  return { adapter, client: adapter.host.client, lifetime, ...manual };
};
export type Demo = ReturnType<typeof openDemo>;

/** Observes the live stream of Fieldnotes, as the workspace activity of the app does. */
export const observeLive = async (demo: Demo) => {
  const envelopes: AgentSessionLiveEnvelope[] = [];
  const stop = await demo.adapter.host.observeAgentSessionLive(FIELDNOTES_CHECKOUT, (envelope) =>
    envelopes.push(envelope),
  );
  await demo.advance(0);
  return { envelopes, stop };
};

export const chatOf = async (demo: Demo, title: string) => {
  const chats = await demo.client.workspaceSessionListActive("fieldnotes");
  const chat = chats.find((candidate) => candidate.manualTitle === title);
  if (!chat?.externalSessionId) throw new Error(`The sample has no chat "${title}".`);
  const ref = {
    ...FIELDNOTES_CHECKOUT,
    runtimeKind: chat.runtimeKind,
    workingDirectory: chat.executionTarget.workingDirectory,
    externalSessionId: chat.externalSessionId,
  };
  return {
    chat,
    ref,
    target: { ...ref, sessionScope: { kind: "repository" as const, workspaceId: "fieldnotes" } },
  };
};

export const taskOf = async (demo: Demo, title: string) => {
  const task = (await demo.client.tasksListAll(FIELDNOTES)).find((item) => item.title === title);
  if (!task) throw new Error(`The sample has no task "${title}".`);
  return task;
};

/** The live state of a session that the demo must have. */
export const liveSession = async (
  demo: Demo,
  ref: Parameters<HostClient["agentSessionLiveRead"]>[0],
) => {
  const live = await demo.client.agentSessionLiveRead(ref);
  if (live.type !== "live") throw new Error(`Session ${ref.externalSessionId} is not live.`);
  return live.session;
};

export const loadClaudeHistory = (
  demo: Demo,
  session: { workingDirectory: string; externalSessionId: string },
) =>
  demo.client.agentRuntimeLoadSessionHistory({
    ...FIELDNOTES_CHECKOUT,
    runtimeKind: "claude",
    workingDirectory: session.workingDirectory,
    externalSessionId: session.externalSessionId,
    runtimePolicy: { kind: "claude" },
    limit: 200,
  });

type WorkflowLaunch = Parameters<HostClient["agentSessionWorkflowLaunch"]>[0];
type LaunchExtra = Partial<Pick<WorkflowLaunch, "goal" | "startup" | "targetBranch">>;

/** Starts the Builder of a task. */
export const buildLaunch = (demo: Demo, taskId: string, extra: LaunchExtra = {}) =>
  demo.client.agentSessionWorkflowLaunch({
    ...FIELDNOTES_CHECKOUT,
    taskId,
    policy: {
      kind: "manual",
      actionId: "build_implementation_start",
      decision: {
        startMode: "fresh",
        selectedModel: { runtimeKind: "opencode", providerId: "vega", modelId: "vega-2-pro" },
      },
    },
    instruction: { kind: "kickoff" },
    ...extra,
  });

/** Starts the Spec role of a task. */
export const specLaunch = (demo: Demo, taskId: string, extra: LaunchExtra = {}) =>
  demo.client.agentSessionWorkflowLaunch({
    ...FIELDNOTES_CHECKOUT,
    taskId,
    policy: {
      kind: "manual",
      actionId: "spec_initial",
      decision: {
        startMode: "fresh",
        selectedModel: { runtimeKind: "claude", providerId: "claude", modelId: "claude-lyra-3" },
      },
    },
    instruction: { kind: "kickoff" },
    ...extra,
  });
