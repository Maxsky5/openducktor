import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { AgentSessionLiveRef } from "@openducktor/contracts";
import type { AntigravityLiveChange, AntigravityLivePublisher } from "./antigravity-live-change";

type PromptSuggestionsUpdate = Extract<
  SessionUpdate,
  { sessionUpdate: "prompt_suggestions_update" }
>;

/**
 * The text of the first prompt suggestion that holds only `text` blocks, with the block texts
 * joined. An empty list, or a list with no such suggestion, gives `null`.
 */
export const selectAntigravityPromptSuggestion = (
  update: PromptSuggestionsUpdate,
): string | null => {
  for (const { prompt } of update.suggestions) {
    if (prompt.length > 0 && prompt.every(isTextBlock))
      return prompt.map((block) => block.text).join("");
  }
  return null;
};

type ContentBlock = PromptSuggestionsUpdate["suggestions"][number]["prompt"][number];

const isTextBlock = (block: ContentBlock): block is Extract<ContentBlock, { type: "text" }> =>
  block.type === "text";

/**
 * The latest prompt suggestion of a live session that it did not report yet. ACP does not order
 * `prompt_suggestions_update` against the answer of `session/prompt`, so a suggestion that arrives
 * while a prompt is open waits for the change that ends the turn.
 */
export class AntigravityPromptSuggestion {
  private held: { readonly text: string | null } | null = null;

  /** Keeps the selection of an update until the session reports it. */
  hold(update: PromptSuggestionsUpdate): void {
    this.held = { text: selectAntigravityPromptSuggestion(update) };
  }

  /** The part of a change that reports the held suggestion. It is empty while a prompt is open. */
  take(
    ref: AgentSessionLiveRef,
    promptOpen: boolean,
  ): Pick<AntigravityLiveChange, "composerPrediction"> {
    const held = this.held;
    if (promptOpen || !held) return {};
    this.held = null;
    return { composerPrediction: { ref, text: held.text } };
  }

  /**
   * Reports the held suggestion alone, while no prompt is open, with no snapshot that did not
   * change. The live adapter reports a failed publish as a fault.
   */
  publish(publisher: AntigravityLivePublisher, ref: AgentSessionLiveRef): void {
    void publisher({ snapshots: [], removedRefs: [], events: [], ...this.take(ref, false) }).catch(
      () => undefined,
    );
  }
}
