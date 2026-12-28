import type { OdtWorkflowDesignerToolName } from "@openducktor/contracts";
import { Effect } from "effect";
import type { JSONType } from "zod";
import {
  createOdtWorkflowsRunnerTools,
  createOdtWorkflowsServerTools,
} from "../odt-workflows-bridge-service";

/**
 * The runner part and the server part in one process. The runner composition runs the same parts
 * with the runner link between them.
 */
export const createOdtWorkflowsBridgeService = ({
  callerChains,
  designerApprovals,
  workflowsReadiness,
  ...server
}: Parameters<typeof createOdtWorkflowsServerTools>[0] &
  Parameters<typeof createOdtWorkflowsRunnerTools>[0]) => {
  const { ready, connected, prepare } = createOdtWorkflowsRunnerTools({
    callerChains,
    designerApprovals,
    workflowsReadiness,
  });
  const { invokeForwarded } = createOdtWorkflowsServerTools(server);
  return {
    ready,
    connected,
    invokeForwarded,
    invoke: <Name extends OdtWorkflowDesignerToolName>(toolName: Name, body: JSONType) =>
      prepare(toolName, body).pipe(
        Effect.flatMap((call) => invokeForwarded(toolName, call.body, call.caller)),
      ),
  };
};
