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

export type SystemOpenInToolKind = "file_manager" | "terminal" | "editor";

/**
 * The kind of each Open In tool. The host opens a file only in an `editor`. It opens the folder of
 * the file in a `terminal`, because `open -a Terminal <file>` can run the file as a script.
 */
export const SYSTEM_OPEN_IN_TOOL_KINDS = {
  finder: "file_manager",
  explorer: "file_manager",
  "xdg-open": "file_manager",
  terminal: "terminal",
  iterm2: "terminal",
  ghostty: "terminal",
  vscode: "editor",
  cursor: "editor",
  zed: "editor",
  "intellij-idea": "editor",
  webstorm: "editor",
  pycharm: "editor",
  phpstorm: "editor",
  rider: "editor",
  rustrover: "editor",
  "android-studio": "editor",
} as const satisfies Record<SystemOpenInToolId, SystemOpenInToolKind>;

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

/** Opens one file in an app, opens it with the default app of its type, or reveals it. */
export const systemOpenFileRequestSchema = z.strictObject({
  runnerId: runnerIdSchema,
  /** Absolute path of a file on the runner machine. */
  filePath: z.string().trim().min(1),
  target: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("tool"), toolId: systemOpenInToolIdSchema }),
    z.strictObject({ kind: z.literal("default_app") }),
    z.strictObject({ kind: z.literal("reveal") }),
  ]),
});
export type SystemOpenFileRequest = z.infer<typeof systemOpenFileRequestSchema>;
export type SystemOpenFileTarget = SystemOpenFileRequest["target"];

/** Opens a URL in the system browser of the runner machine. */
export const openExternalUrlInputSchema = z.strictObject({
  runnerId: runnerIdSchema,
  url: z.string().trim().min(1),
});
