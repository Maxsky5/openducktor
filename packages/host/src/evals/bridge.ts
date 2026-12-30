import type {
  SubagentModelPage,
  SubagentModelSearch,
  SubagentStartInput,
  SubagentStartReply,
  SendSessionMessageInput,
  SendSessionMessageResult,
} from "@openducktor/contracts";
import type { McpRequestObserver } from "@openducktor/mcp-server";
import { Effect } from "effect";
import { createMcpHostBridgeServer } from "../adapters/mcp/mcp-host-bridge-server";
import type { CreateNodeHostCommandRouterInput } from "../composition/node/node-host-command-router-types";
import { HostValidationError } from "../effect/host-errors";

export type DelegationSimulation = {
  search(input: SubagentModelSearch): SubagentModelPage;
  launch(input: SubagentStartInput): SubagentStartReply;
  send(input: SendSessionMessageInput): SendSessionMessageResult;
};

const reject = () =>
  Effect.fail(
    new HostValidationError({
      field: "tool",
      message: "This tool is unavailable during evaluation.",
    }),
  );
const simulate = <T>(call: () => T) =>
  Effect.try({
    try: call,
    catch: (cause) =>
      new HostValidationError({
        field: "tool",
        message: cause instanceof Error ? cause.message : String(cause),
      }),
  });

export function createEvaluationBridge(
  tools: DelegationSimulation,
  observe: McpRequestObserver,
): Required<Pick<CreateNodeHostCommandRouterInput, "mcpHostBridge" | "mcpDelegation">> {
  return {
    mcpHostBridge: (input) =>
      createMcpHostBridgeServer({
        ...input,
        observe,
        bridgeService: { ...input.bridgeService, invoke: reject, invokeBrowserTool: reject },
      }),
    mcpDelegation: {
      subagents: {
        odt_list_subagent_models: (_, input) => simulate(() => tools.search(input)),
        odt_start_subagent: (_, input) => simulate(() => tools.launch(input)),
        odt_answer_subagent_question: reject,
        odt_get_subagent: reject,
        odt_stop_subagent: reject,
      },
      sessionTools: {
        send: (_, caller, input) => (caller?.direct ? simulate(() => tools.send(input)) : reject()),
        read: reject,
        list: reject,
        wait: reject,
      },
    },
  };
}
