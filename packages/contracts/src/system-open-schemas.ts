import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";

export const systemOpenInToolIdValues = [
  "finder",
  "explorer",
  "xdg-open",
  "terminal",
  "iterm2",
  "ghostty",
  "vscode",
  "cursor",
  "zed",
  "intellij-idea",
  "webstorm",
  "pycharm",
  "phpstorm",
  "rider",
  "rustrover",
  "android-studio",
] as const;

export const systemOpenInToolIdSchema = z.enum(systemOpenInToolIdValues);
export type SystemOpenInToolId = z.infer<typeof systemOpenInToolIdSchema>;

export const systemOpenInToolInfoSchema = z.object({
  toolId: systemOpenInToolIdSchema,
  iconDataUrl: z.string().min(1).nullable().optional(),
});
export type SystemOpenInToolInfo = z.infer<typeof systemOpenInToolInfoSchema>;

export const systemOpenInToolListSchema = z.array(systemOpenInToolInfoSchema);
export type SystemOpenInToolList = z.infer<typeof systemOpenInToolListSchema>;

export const systemListOpenInToolsRequestSchema = z.object({
  runnerId: runnerIdSchema,
  forceRefresh: z.boolean().optional(),
});
export type SystemListOpenInToolsRequest = z.infer<typeof systemListOpenInToolsRequestSchema>;

export const systemOpenDirectoryInToolRequestSchema = z.object({
  runnerId: runnerIdSchema,
  directoryPath: z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0, {
      message: "Directory path is required",
    }),
  toolId: systemOpenInToolIdSchema,
});
export type SystemOpenDirectoryInToolRequest = z.infer<
  typeof systemOpenDirectoryInToolRequestSchema
>;

/** Opens a URL in the system browser of the runner machine. */
export const openExternalUrlInputSchema = z.strictObject({
  runnerId: runnerIdSchema,
  url: z.string().trim().min(1),
});
