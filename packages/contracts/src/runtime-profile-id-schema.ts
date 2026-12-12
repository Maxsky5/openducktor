import { z } from "zod";

/** The ID of a runtime profile. It has its own module, so schemas that the runtime schemas load can use it. */
export const runtimeProfileIdSchema = z.string().trim().min(1).max(64);
export type RuntimeProfileId = z.infer<typeof runtimeProfileIdSchema>;
