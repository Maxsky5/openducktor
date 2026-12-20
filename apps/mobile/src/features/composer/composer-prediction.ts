import type { ComposerFieldText } from "./composer-presentation";
import type { PlaceholderKey } from "./composer-text-field";

const ACCEPT_LABEL = "Use suggested prompt";

/** The field shows the prediction, and a screen reader reads it with the way to use it. */
export const predictionFieldText = (prediction: string): ComposerFieldText => ({
  placeholder: prediction,
  hint: `Suggested message: ${prediction}. Type a space or tap ${ACCEPT_LABEL} to insert it.`,
});

/** The Space key pill after the prediction. A tap on it runs `accept`. */
export const predictionKeyHint = (accept: () => void): PlaceholderKey => ({
  label: "␣ Space",
  accessibilityLabel: ACCEPT_LABEL,
  onPress: accept,
});
