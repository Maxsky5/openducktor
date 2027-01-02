import { createCachedLoader } from "@/lib/lazy-view";

/** The route of the Usage page. */
export const USAGE_PATH = "/usage";

export const AGENT_ASSETS_PATH = "/agent-assets";

export const agentAssetsPageLoader = createCachedLoader("Agent assets page", () =>
  import("./agent-assets/agent-assets-page").then((module) => ({
    default: module.AgentAssetsPage,
  })),
);

export const routinesPageLoader = createCachedLoader("Routines page", () =>
  import("./routines/routines-page").then((module) => ({
    default: module.RoutinesPage,
  })),
);

export const usagePageLoader = createCachedLoader("Usage page", () =>
  import("./usage/usage-page").then((module) => ({
    default: module.UsagePage,
  })),
);

// The canvas library loads only with the editor.
export const workflowEditorPageLoader = createCachedLoader("Workflow editor page", () =>
  import("./workflows/workflow-editor-page").then((module) => ({
    default: module.WorkflowEditorPage,
  })),
);
