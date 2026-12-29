import { formatRuntimeProfileAuthErrorMessage } from "../../domain/runtimes/runtime-profile-launch-fields";

export const formatClaudeAuthErrorMessage = (
  profileLabel: string,
  loginFolder: string | null,
  detail?: string | null,
): string => formatRuntimeProfileAuthErrorMessage("claude", profileLabel, loginFolder, detail);
