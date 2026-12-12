import { z } from "zod";
import { browserTabOwnerSchema } from "../browser-tab-schemas";
import { voidOperationResultSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";

// The browser tabs and the HTML previews of a runner that the server calls. The browser and the
// preview files live only on the runner. The MCP bridge of the runner runs the agent tools itself.

const workspaceRefSchema = z.strictObject({ workspaceId: z.string().min(1) });

export const BROWSER_OPERATIONS = {
  "browser.closeOwnerTabs": {
    input: z.strictObject({ owner: browserTabOwnerSchema }),
    result: z.strictObject({ closed: z.boolean(), closedCount: z.number().int().nonnegative() }),
  },
  /** Closes the tabs of a removed workspace and deletes its browser data. */
  "browser.removeWorkspace": { input: workspaceRefSchema, result: voidOperationResultSchema },
} satisfies Record<string, RunnerLinkOperationSchema>;

export const HTML_PREVIEW_OPERATIONS = {
  /** Deletes the HTML previews of a removed workspace. */
  "htmlPreviews.removeWorkspace": { input: workspaceRefSchema, result: voidOperationResultSchema },
} satisfies Record<string, RunnerLinkOperationSchema>;
