import { must } from "../../motion/dom";
import { settleIn } from "../../motion/effects";
import type { SceneBuilder } from "../../motion/scene";
import { composerActivity, composerDraft, contextMeter } from "../../replicas/shell/composer";
import { pointer } from "../../replicas/shell/cursor";
import { terminalOutput } from "../../replicas/studio/terminal-output";
import { follow, transcript } from "../../replicas/transcript/rows";
import { contextUse } from "../../sample/sessions";
import { EXCERPT, FIX_CALLS, FIX_TURN, ROWS, SESSION, USED_BEFORE } from "./sample";

/** Seconds that a call of the agent runs. The scene plays the work of the agent as a time lapse. */
const CALL = 0.35;

/** Seconds from the end of a call to the next call. */
const BETWEEN_CALLS = 0.12;

/** Seconds that the visitor reads the failed test before the selection. */
const READ_FAILURE = 0.8;

/** Seconds that the last frame holds before the loop ends. */
const HOLD = 2.8;

/**
 * The visitor sends terminal output to the agent. The last test of the Test terminal fails. The
 * visitor drags over its error, and Add to chat shows in the terminal. A click puts the rows in the
 * draft as a chip and moves the focus to the message box, so the visitor types at once. The agent
 * reads the dialog, fixes it, and runs the tests. The markup holds the last frame.
 */
export const build: SceneBuilder = (scene) => {
  const root = must(scene.stage, "[data-root]");
  const row = (name: string): HTMLElement => must(root, `[data-row="${name}"]`);
  const cursor = pointer(scene, root);
  const terminal = terminalOutput(scene, root, must(root, '[data-term="test"]'), cursor);
  const restart = must(root, "[data-restart]");
  const composer = composerDraft(scene, root);
  const chip = must(composer.editor, "[data-draft-excerpt]");
  const setActivity = composerActivity(root);
  const setUse = contextMeter(must(root, "[data-meter]"));
  const rows = transcript(scene, root);

  // Start: the first turn is done, and bun test runs. Four tests passed.
  terminal.reset(ROWS.passed);
  restart.hidden = false;
  chip.hidden = true;
  setUse(contextUse(SESSION, USED_BEFORE));
  setActivity("idle");
  follow(scene, must(root, "[data-track]"));

  // 1. The last test fails, and the command ends.
  const failed = 0.6;
  terminal.print(ROWS.passed + 1, ROWS.failed, failed);
  const ended = failed + 0.25;
  terminal.print(ROWS.failed + 1, ROWS.all, ended);
  terminal.prompt(ended + 0.1);
  scene.at(ended + 0.1, () => {
    restart.hidden = true;
  });
  scene.mark("failed", failed);

  // 2. The visitor drags over the error. Add to chat shows when the selection ends.
  const selected = terminal.select(EXCERPT.first, EXCERPT.last, ended + READ_FAILURE, 0.9, 1);
  scene.mark("select", selected);

  // 3. The visitor selects Add to chat. The rows go to the draft as a chip, and the message box
  //    takes the focus.
  const added = cursor.click(terminal.button, selected + 0.6, 0.8);
  terminal.add(added + 0.03);
  composer.focus(added + 0.03);
  composer.draft(added + 0.03);
  composer.ready(added + 0.03);
  scene.at(added + 0.03, () => {
    chip.hidden = false;
    scene.run(settleIn([chip]));
  });
  scene.mark("add", added);

  // 4. The visitor types a short message after the chip and sends it.
  const written = composer.type(FIX_TURN.message, added + 0.8, 17);
  const sent = cursor.click(() => composer.button, written + 0.3, 0.75);
  composer.send(sent + 0.05);
  scene.at(sent + 0.05, () => {
    chip.hidden = true;
    setActivity("working");
  });
  rows.show(row("fix-message"), sent + 0.1);
  scene.mark("send", sent);
  cursor.hide(sent + 0.4);

  // 5. The agent reads the dialog, puts the handler back, runs the tests, and replies.
  let time = sent + 0.9;
  for (const { id } of FIX_CALLS) time = rows.tool(row(id), time, CALL) + BETWEEN_CALLS;
  const done = rows.say(row("fix-reply"), time + 0.2);
  scene.at(done, () => {
    setActivity("idle");
    setUse(contextUse(SESSION));
  });
  scene.mark("done", done);
  scene.endAt(done + HOLD);
};
