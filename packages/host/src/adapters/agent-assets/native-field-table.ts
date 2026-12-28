import type { AgentAssetNativeField } from "@openducktor/contracts";

type NativeFieldRow = Omit<AgentAssetNativeField, "values" | "deprecated"> &
  Partial<Pick<AgentAssetNativeField, "values" | "deprecated">>;

/** Builds a field table. A row states `values` only for an enum, and `deprecated` only when true. */
export const nativeFields = (rows: ReadonlyArray<NativeFieldRow>): AgentAssetNativeField[] =>
  rows.map((row) => ({ values: [], deprecated: false, ...row }));
