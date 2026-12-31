import type { StartupInstruction } from "@openducktor/contracts";
import type { ReactElement } from "react";
import type { StyleProp, TextStyle } from "react-native";
import { Text } from "@/ui/text";
import { useAnnounce } from "@/ui/use-announce";

const INSTRUCTION_TEXT = {
  submitting: "Sending the first message.",
  accepted: null,
  queued: "The first message is queued.",
  not_sent: "The first message was not sent.",
  unknown: "The first message is not confirmed. Check the session before you send it again.",
} satisfies Record<StartupInstruction["state"], string | null>;

export function StartupInstructionNotice({
  instruction,
  headerNamesStep = false,
  style,
}: {
  instruction: StartupInstruction | undefined;
  /** The header of a closed card names the running step, so the notice does not repeat it. */
  headerNamesStep?: boolean;
  style?: StyleProp<TextStyle>;
}): ReactElement | null {
  const baseMessage = instruction ? INSTRUCTION_TEXT[instruction.state] : null;
  const message =
    baseMessage && instruction?.state === "unknown" && instruction.submissionId
      ? `${baseMessage} Submission ID: ${instruction.submissionId}.`
      : baseMessage;
  useAnnounce(message);
  return message && !(headerNamesStep && instruction?.state === "submitting") ? (
    <Text variant="footnote" tone="secondary" accessibilityLiveRegion="polite" style={style}>
      {message}
    </Text>
  ) : null;
}
