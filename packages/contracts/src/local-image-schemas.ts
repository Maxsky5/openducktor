import { workspaceIdSchema } from "./workspace-id-schemas";
import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";

/** The image types that `local_image_read` reads. */
export const LOCAL_IMAGE_MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

/** Larger files fail, so one read cannot fill the memory of the app. */
export const LOCAL_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/** An image file on the host, such as one that an agent shows in a reply. */
export const screenshotFileNameSchema = z
  .string()
  .regex(/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z-\d{9}-[a-f0-9-]{36}\.png$/);
export const screenshotOfPath = (path: string) => {
  const segments = path.replaceAll("\\", "/").split("/");
  if (segments.at(-4) !== "browser" || segments.at(-3) !== "screenshots") return;
  const workspace = workspaceIdSchema.safeParse(segments.at(-2)),
    file = screenshotFileNameSchema.safeParse(segments.at(-1));
  if (workspace.success && file.success)
    return { workspaceId: workspace.data, fileName: file.data };
};
export const localImageReadInputSchema = z.strictObject({
  screenshot: z
    .strictObject({ workspaceId: workspaceIdSchema, fileName: screenshotFileNameSchema })
    .optional(),
  runnerId: runnerIdSchema,
  path: z.string().trim().min(1),
});
export type LocalImageReadInput = z.infer<typeof localImageReadInputSchema>;

export const localImageReadResultSchema = z.strictObject({
  mediaType: z.enum(LOCAL_IMAGE_MEDIA_TYPES),
  bytesBase64: z.string().min(1),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});
export type LocalImageReadResult = z.infer<typeof localImageReadResultSchema>;
