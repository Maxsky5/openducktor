import {
  delegatedModelObjects,
  formatModelMention,
  type ModelTarget,
} from "@openducktor/contracts";
import { subagentModelSelection } from "@openducktor/core";

export function displayDelegatedPrompt(text: string, parent: ModelTarget): string {
  let display = "";
  let cursor = 0;
  for (const { start, end, model } of delegatedModelObjects(text)) {
    display +=
      text.slice(cursor, start) + formatModelMention(subagentModelSelection(parent, model));
    cursor = end;
  }
  return display + text.slice(cursor);
}
