import { Effect } from "effect";
import type { ToolDiscoveryId, ToolDiscoveryPort } from "../ports/tool-discovery-port";

/** Finds each tool at its given path. A tool or a saved path that the test does not give dies. */
export const stubTools = (paths: Partial<Record<ToolDiscoveryId, string>>): ToolDiscoveryPort => ({
  discoverTool(toolId) {
    return this.resolveTool(toolId);
  },
  resolveTool(toolId) {
    const path = paths[toolId];
    return path === undefined
      ? Effect.die(new Error(`Missing fake tool path for ${toolId}`))
      : Effect.succeed({
          displayLabel: "Test tool",
          path,
          sourceCategory: "provided_path",
        });
  },
  resolveToolPath(toolId) {
    const path = paths[toolId];
    return path === undefined
      ? Effect.die(new Error(`Missing fake tool path for ${toolId}`))
      : Effect.succeed(path);
  },
  validateToolPath(toolId, executablePath) {
    const expectedPath = paths[toolId];
    return expectedPath === executablePath
      ? Effect.succeed({
          displayLabel: "Saved path",
          path: executablePath,
          sourceCategory: "provided_path",
        })
      : Effect.die(new Error(`Unexpected fake tool path for ${toolId}: ${executablePath}`));
  },
});
