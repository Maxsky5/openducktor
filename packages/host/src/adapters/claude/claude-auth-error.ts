import { z } from "zod";
import { formatRuntimeProfileAuthErrorMessage } from "../../domain/runtimes/runtime-profile-launch-fields";
import { findInCauseChain } from "../../effect/host-errors";

const ClaudeErrorNodeSchema = z.object({
  error: z.string().catch("").optional(),
});

/** Checks whether an error or SDK message carries Claude's structured `authentication_failed` code. */
export const isClaudeAuthenticationError = (cause: unknown): boolean =>
  findInCauseChain(cause, (link): link is string | { error: string } => {
    if (link === "authentication_failed") return true;
    const parsed = ClaudeErrorNodeSchema.safeParse(link);
    return parsed.success && parsed.data.error === "authentication_failed";
  }) !== null;

export const formatClaudeAuthErrorMessage = (
  profileLabel: string,
  loginFolder: string | null,
  detail?: string | null,
): string => formatRuntimeProfileAuthErrorMessage("claude", profileLabel, loginFolder, detail);
