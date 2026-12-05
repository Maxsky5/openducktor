import type { AgentAssetNativeField } from "@openducktor/contracts";

/**
 * The keys that the editor edits as options in a file that several runtimes can read: the fields
 * that no form field writes, unless a reader of the file reads the key as an object. The native
 * text holds an object field. Pass the native fields of each reader of the file.
 */
export const agentAssetOptionKeys = (
  readers: ReadonlyArray<ReadonlyArray<AgentAssetNativeField>>,
): Set<string> => {
  const objects = new Set<string>();
  const keys = new Set<string>();
  for (const field of readers.flat()) {
    if (field.type === "object") objects.add(field.key);
    else if (field.setBy === undefined) keys.add(field.key);
  }
  return new Set([...keys].filter((key) => !objects.has(key)));
};
