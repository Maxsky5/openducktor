import type { AgentSessionRecord, RuntimeKind } from "@openducktor/contracts";
import type { AgentModelSelection } from "@openducktor/core";

/**
 * The selected model as a session record stores it, with its runtime kind. A model without a
 * profile gets the profile of its session when that is not the default one.
 */
export const toRecordSelectedModel = (
  sessionDescription: string,
  { runtimeKind, runtimeProfileId }: { runtimeKind: RuntimeKind; runtimeProfileId: string },
  model: AgentModelSelection,
): NonNullable<AgentSessionRecord["selectedModel"]> => {
  if (!model.runtimeKind) {
    throw new Error(`${sessionDescription} selected model is missing runtime kind.`);
  }
  if (model.runtimeKind !== runtimeKind) {
    throw new Error(
      `${sessionDescription} selected model runtime kind does not match session runtime kind.`,
    );
  }
  const selection = { ...model, runtimeKind };
  if (model.runtimeProfileId === undefined && runtimeProfileId !== runtimeKind) {
    selection.runtimeProfileId = runtimeProfileId;
  }
  return selection;
};
