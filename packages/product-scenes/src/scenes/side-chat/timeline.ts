import { must } from "../../motion/dom";
import { pop } from "../../motion/effects";
import type { SceneBuilder } from "../../motion/scene";
import { typeText } from "../../motion/text";
import { composerDraft } from "../../replicas/shell/composer";
import { CHILD_LABELS } from "../../replicas/studio/ChildSession";
import { childSession } from "../../replicas/studio/child-session";
import { composerMenu } from "../../replicas/studio/composer-menu";
import { studioWindow } from "../../replicas/studio/studio";
import { tooltip } from "../../replicas/ui/tip";
import {
  BUILDER_NAV,
  FIRST_FRAME,
  FOLLOW_UP,
  PARENT,
  QUESTION,
  SIDE_COMMAND,
  USED_BEFORE,
} from "./sample";

/**
 * The visitor asks a question while the agent works. The Builder runs all the tests, so the visitor
 * sends /side with the question. The side chat opens in the right panel and answers, and the
 * Builder finishes its turn at the same time. Then Mention in parent puts the side chat in the
 * draft of the Builder, and the visitor types the next message. The markup holds the last frame.
 */
export const build: SceneBuilder = (scene) => {
  const studio = studioWindow(scene);
  const { root, rows, cursor } = studio;
  const row = (id: string): HTMLElement => must(studio.track, `[data-row="${id}"]`);
  const composer = composerDraft(scene, root);
  const { editor, typed } = composer;
  const chip = must(editor, "[data-chip]");
  const slash = composerMenu(root, "slash");
  const child = childSession(scene, root);
  const mention = must(child.view, "[data-mention-parent]");
  const tip = tooltip(scene, root);

  // Start: the Builder rebased the branch, and all the tests run. The draft is empty.
  studio.apply(FIRST_FRAME, "working");
  child.close(CHILD_LABELS.starting);
  chip.hidden = true;
  typed.textContent = "";
  editor.removeAttribute("data-draft");
  composer.button.removeAttribute("data-ready");
  const endTests = rows.running(row("all-tests"));

  // The visitor types /side. The slash menu filters its commands, and it closes at the space.
  const focused = cursor.click(() => editor, 0.6, 0.8);
  composer.focus(focused);
  const command = `/${SIDE_COMMAND.trigger}`;
  const typing = focused + 0.3;
  composer.draft(typing);
  composer.ready(typing);
  const commanded = typeText(scene, typed, command, typing, {
    charsPerSecond: 8,
    onText: (text) => {
      if (text === "/") slash.open();
      slash.filter(text.slice(1));
    },
  });
  scene.mark("command", commanded);
  const asking = commanded + 0.55;
  scene.at(asking, () => slash.close());
  const asked = typeText(scene, typed, ` ${QUESTION}`, asking, {
    charsPerSecond: 26,
    prefix: command,
  });

  // Send opens the tab of the side chat at once. The draft stays until the side chat has the
  // question. The Builder does not stop.
  const sent = cursor.click(() => composer.button, asked + 0.2, 0.6);
  scene.mark("sent", sent);
  child.open(sent + 0.05, true);
  studio.patch(sent + 0.15, { focus: "panel" });
  cursor.hide(sent + 0.35);

  // The side chat starts from the last reply of the Builder, then it shows the question.
  const started = sent + 1.45;
  child.started(started, QUESTION);
  composer.send(started);
  scene.mark("started", started);
  rows.show(child.row("question"), started + 0.15);
  rows.tool(child.row("child-search"), started + 0.75, 0.35);
  const read = rows.tool(child.row("child-read"), started + 1.2, 0.3);
  const answered = rows.say(child.row("answer"), read + 0.4, 24);
  scene.at(answered, () => child.setState("idle"));
  scene.mark("answered", answered);

  // The Builder works on at the same time: the tests end, it pushes, and it ends its turn.
  endTests(started + 1.1);
  const pushed = rows.tool(row("push"), started + 1.4, 0.7);
  const ended = rows.say(row("result"), pushed + 0.4, 20);
  studio.patch(ended, { activity: "idle" });
  studio.context(PARENT, USED_BEFORE, started, ended);
  studio.sessions.update(BUILDER_NAV, ended, { tone: "done", running: false, time: "now" });

  // Mention in parent puts a chip of the side chat in the draft of the Builder.
  const settled = Math.max(answered, ended);
  const onMention = cursor.point(() => mention, settled + 0.45, 0.8);
  scene.at(onMention - 0.05, () => mention.toggleAttribute("data-hover", true));
  scene.at(onMention + 0.1, () => tip.show(mention, CHILD_LABELS.mentionTip));
  const mentioned = cursor.click(() => mention, onMention + 0.85, 0.05);
  scene.mark("mentioned", mentioned);
  scene.at(mentioned, () => tip.hide());
  studio.patch(mentioned + 0.1, { focus: "chat" });
  composer.draft(mentioned + 0.05);
  composer.ready(mentioned + 0.05);
  scene.at(mentioned + 0.05, () => {
    chip.hidden = false;
    scene.run(pop(chip, 1.08));
  });

  // The visitor clicks the draft and types the next message after the chip.
  const back = cursor.click(() => editor, mentioned + 0.45, 0.75);
  scene.at(mentioned + 0.6, () => mention.removeAttribute("data-hover"));
  composer.focus(back);
  const written = typeText(scene, typed, FOLLOW_UP, back + 0.25, { charsPerSecond: 24 });
  cursor.hide(written + 0.2);
  scene.endAt(written + 2.3);
};
