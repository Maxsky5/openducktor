import { modelMentionLabel, type ModelTarget } from "@openducktor/contracts";
import type { ClientFeedback } from "@openducktor/frontend-core/platform/client-feedback";
import { MODEL_UNAVAILABLE_GUIDANCE } from "@openducktor/frontend-core/sessions/composer/model-mentions";
import type { AppTheme } from "@/theme/tokens";

export const MODEL_MENTION_SIZE = 15;

/** Keep short names together. Let longer names wrap at word boundaries on a phone. */
export const inlineModelName = (name: string, fontScale: number): string =>
  name.length * fontScale <= 24 ? name.replaceAll(" ", "\u00a0") : name;

export const modelMentionStyle = (theme: AppTheme, unavailable: boolean, compact = false) => ({
  fontFamily: theme.fonts.sans.bold,
  fontWeight: "700" as const,
  fontSize: compact ? 13 : MODEL_MENTION_SIZE,
  color: unavailable ? theme.desktop.warningMuted : theme.desktop.transcriptFileLinkForeground,
});

export function showModelDetails(
  feedback: ClientFeedback,
  target: ModelTarget,
  unavailable: boolean,
) {
  const label = modelMentionLabel(target);
  if (unavailable) feedback.show("warning", MODEL_UNAVAILABLE_GUIDANCE, { description: label });
  else feedback.show("info", label);
}
