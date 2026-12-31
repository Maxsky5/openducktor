import "../../test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { formatModelMention, formatPromptModelMention } from "@openducktor/contracts";
import {
  createModelMentionSegment,
  createTextSegment,
} from "../../drafts/agent-chat-composer-draft";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { useSessionStartKickoffDraft } from "./use-session-start-kickoff-draft";

type Props = Parameters<typeof useSessionStartKickoffDraft>[0];

describe("useSessionStartKickoffDraft", () => {
  test("keeps the original instruction, whitespace and model order when customization is toggled", async () => {
    const target = {
      runtimeKind: "claude",
      runtimeProfileId: "team",
      providerId: "claude",
      modelId: "haiku",
    } as const;
    const other = { ...target, runtimeProfileId: "claude", efforts: ["low", "high"] };
    const harness = createHookHarness(useSessionStartKickoffDraft, {
      requestId: "one",
      open: true,
      prompt: "Default",
    } satisfies Props);
    await harness.mount();
    try {
      await harness.run((draft) => draft.setEnabled(true));
      await harness.run((draft) =>
        draft.setEditor({
          segments: [
            createTextSegment("  Ask "),
            createModelMentionSegment(target),
            createTextSegment(" and "),
            createModelMentionSegment(other),
            createTextSegment(" about @literal.\n"),
          ],
        }),
      );
      await harness.run((draft) => draft.setEnabled(false));
      expect(harness.getLatest().value).toBe("Default");
      await harness.run((draft) => draft.setEnabled(true));
      expect(harness.getLatest().value).toBe(
        `  Ask ${formatModelMention(target)} and ${formatPromptModelMention(other)} about @literal.\n`,
      );
    } finally {
      await harness.unmount();
    }
  });

  test("sends the resolved prompt until the user customizes it", async () => {
    const harness = createHookHarness(useSessionStartKickoffDraft, {
      requestId: "one",
      open: true,
      prompt: "Build the task.",
    } satisfies Props);
    await harness.mount();
    try {
      expect(harness.getLatest()).toMatchObject({
        hasPrompt: true,
        enabled: false,
        value: "Build the task.",
      });
      await harness.run((draft) => draft.setEnabled(true));
      expect(harness.getLatest()).toMatchObject({ enabled: true, text: "Build the task." });
      await harness.run((draft) => draft.setText("   "));
      expect(harness.getLatest()).toMatchObject({ invalid: true, value: "   " });
      await harness.update({
        requestId: "two",
        open: true,
        prompt: "Review the task.",
      });
      expect(harness.getLatest()).toMatchObject({
        enabled: false,
        invalid: false,
        value: "Review the task.",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("has no value when the launch has no prompt", async () => {
    const harness = createHookHarness(useSessionStartKickoffDraft, {
      requestId: "one",
      open: true,
      prompt: " \n ",
    } satisfies Props);
    await harness.mount();
    try {
      expect(harness.getLatest()).toMatchObject({ hasPrompt: false, value: undefined });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the custom text while Goal mode hides the prompt", async () => {
    const props: Props = {
      requestId: "one",
      open: true,
      prompt: "Build the task.",
    };
    const harness = createHookHarness(useSessionStartKickoffDraft, props);
    await harness.mount();
    try {
      await harness.run((draft) => draft.setEnabled(true));
      await harness.run((draft) => draft.setText(" "));
      await harness.update({ ...props, prompt: undefined });
      expect(harness.getLatest()).toMatchObject({
        hasPrompt: false,
        invalid: false,
        value: undefined,
      });
      await harness.update(props);
      expect(harness.getLatest()).toMatchObject({ enabled: true, text: " ", invalid: true });
    } finally {
      await harness.unmount();
    }
  });
});
