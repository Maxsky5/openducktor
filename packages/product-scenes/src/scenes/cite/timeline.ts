import { must } from "../../motion/dom";
import { growIn } from "../../motion/effects";
import type { SceneBuilder } from "../../motion/scene";
import { EASE } from "../../motion/tokens";
import { passageComment } from "../../replicas/feedback/passage";
import { composerActivity, composerDraft, contextMeter } from "../../replicas/shell/composer";
import { pointer } from "../../replicas/shell/cursor";
import { sessionList } from "../../replicas/shell/nav-list";
import { follow, transcript } from "../../replicas/transcript/rows";
import { popoverIn } from "../../replicas/ui/popover";
import { contextUse } from "../../sample/sessions";
import { COMMENT, ENTRY, FIRST_USED, OTHERS, SECOND, SESSION } from "./sample";

/**
 * A comment on the exact passage of a reply. The visitor drags over the third step of the fix, and
 * the Comment button follows the selection. The visitor writes the comment in the box at the
 * passage. The comment waits as a chip in the composer, and the passage keeps its mark and its pin.
 * The next message carries the comment, and the agent changes only that step. Then the visitor opens
 * the chip of the sent message, which shows the quote. The markup holds the last frame.
 */
export const build: SceneBuilder = (scene) => {
  const root = must(scene.stage, "[data-root]");
  const row = (name: string): HTMLElement => must(root, `[data-row="${name}"]`);
  const pending = must(root, "[data-pending-feedback]");
  const chip = must(row("message"), "[data-chip]");
  const card = must(row("message"), "[data-comment-card]");
  const composer = composerDraft(scene, root);
  const setActivity = composerActivity(root);
  const setContext = contextMeter(must(root, "[data-meter]"));
  const sessions = sessionList(scene, root);
  const rows = transcript(scene, root);
  const cursor = pointer(scene, root);
  const passage = passageComment(scene, root, cursor);
  follow(scene, must(root, "[data-track]"));

  // Start: the agent gave its fix in the first turn.
  sessions.place([ENTRY, ...OTHERS]);
  setActivity("idle");
  setContext(contextUse(SESSION, FIRST_USED));
  card.hidden = true;
  chip.removeAttribute("data-open");

  // The visitor selects the third step, and the Comment button follows the selection.
  const selected = passage.drag(0.7, 0.9, 0.95);
  scene.mark("selected", selected);
  const onButton = cursor.point(() => passage.button, selected + 0.35, 0.5);
  scene.at(onButton - 0.05, () => passage.button.toggleAttribute("data-hover", true));
  const opened = cursor.click(() => passage.button, onButton + 0.15, 0.05);
  passage.open(opened + 0.05);
  scene.mark("box", opened + 0.05);

  // The visitor writes what the agent must know about this step, and saves the comment.
  const written = passage.type(COMMENT, opened + 0.45, 30);
  const saved = cursor.click(() => passage.save, written + 0.25, 0.65);
  passage.keep(saved + 0.05);
  scene.at(saved + 0.05, () => {
    pending.hidden = false;
    scene.run(growIn(pending, 0.2, EASE.chat));
  });
  composer.ready(saved + 0.05);
  scene.mark("pending", saved + 0.05);

  // The next message carries the comment.
  const focused = cursor.click(() => composer.editor, saved + 0.95, 0.6);
  const typed = composer.type(SECOND.message, focused + 0.15, 26);
  composer.focus(focused);
  const sent = cursor.click(() => composer.button, typed + 0.2, 0.6);
  composer.send(sent);
  passage.send(sent);
  scene.at(sent, () => {
    pending.hidden = true;
    setActivity("working");
  });
  sessions.update(ENTRY.id, sent, { running: true });
  rows.show(row("message"), sent + 0.1);
  scene.mark("sent", sent);

  // The agent answers that point and changes only that step.
  const answered = rows.say(row("answer"), sent + 0.9);
  scene.at(answered, () => {
    setActivity("idle");
    setContext(contextUse(SESSION));
  });
  sessions.update(ENTRY.id, answered, { running: false, time: "now" });
  scene.mark("answered", answered);

  // The chip of the sent message shows the quote and the comment.
  const onChip = cursor.point(() => chip, answered + 0.7, 0.9);
  scene.at(onChip - 0.05, () => chip.toggleAttribute("data-hover", true));
  const shown = cursor.click(() => chip, onChip + 0.15, 0.05);
  scene.at(shown + 0.05, () => {
    chip.toggleAttribute("data-open", true);
    scene.run(popoverIn(card));
  });
  scene.mark("quote", shown + 0.05);
  cursor.hide(shown + 0.8);
  scene.endAt(shown + 3.2);
};
