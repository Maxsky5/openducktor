import type {
  AgentAssetFileRecord,
  AgentAssetRecord,
} from "../../../ports/runtime-agent-asset-port";

/** The record as a file record. Fails the test when only the runtime API reports it. */
export const fileRecord = (record: AgentAssetRecord | undefined): AgentAssetFileRecord => {
  if (record?.origin !== "file") throw new Error(`${record?.name ?? "The record"} has no file.`);
  return record;
};
