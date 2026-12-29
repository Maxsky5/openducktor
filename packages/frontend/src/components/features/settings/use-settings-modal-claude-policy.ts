import { claudeRuntimeConfigSchema, type ClaudeRuntimeConfig } from "@openducktor/contracts";
import { buildNewClaudeDangerousSelectionKey } from "./settings-claude-policy";
import { useDangerAcknowledgement } from "./use-danger-acknowledgement";

export const useSettingsModalClaudePolicy = ({
  open,
  baseline,
  draft,
}: {
  open: boolean;
  baseline: ClaudeRuntimeConfig | null;
  draft: ClaudeRuntimeConfig | null;
}) => {
  const danger = useDangerAcknowledgement(
    open && draft ? buildNewClaudeDangerousSelectionKey({ baseline, draft }) : "",
  );
  const parsed = draft ? claudeRuntimeConfigSchema.safeParse(draft) : null;
  const claudeValidationError =
    parsed && !parsed.success
      ? parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
      : null;
  const claudeSettingsSaveError = claudeValidationError
    ? `Fix Claude settings: ${claudeValidationError}`
    : danger.required && !danger.acknowledged
      ? "Confirm the Claude safety acknowledgement before saving."
      : null;
  return {
    requiresClaudeDangerAcknowledgement: danger.required,
    isClaudeDangerAcknowledged: danger.acknowledged,
    setClaudeDangerAcknowledged: danger.setAcknowledged,
    claudeValidationError,
    claudeSettingsSaveError,
  };
};
