import { type WorkflowLaunchActionId as SessionLaunchActionId } from "@openducktor/workflows";
import type { AgentSessionStartMode } from "@openducktor/core";
import type { SessionStartExistingSessionOption } from "./session-start-types";

export const resolveLaunchStartMode = ({
  launchActionId,
  taskWorkflow,
  existingSessionOptions,
  initialStartMode,
}: {
  launchActionId: SessionLaunchActionId;
  taskWorkflow: import("@openducktor/workflows").TaskWorkflow;
  existingSessionOptions: SessionStartExistingSessionOption[];
  /** The mode that the request asks for. It replaces the default when the launch allows it. */
  initialStartMode?: AgentSessionStartMode | undefined;
}): AgentSessionStartMode => {
  const { startModes, defaultStartMode } = taskWorkflow.launchDefinition(launchActionId);
  const preferredStartMode =
    initialStartMode && startModes.includes(initialStartMode) ? initialStartMode : defaultStartMode;
  const needsMissingSession = preferredStartMode !== "fresh" && existingSessionOptions.length === 0;
  return needsMissingSession && startModes.includes("fresh") ? "fresh" : preferredStartMode;
};
