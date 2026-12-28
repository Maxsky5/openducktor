import { must } from "../../motion/dom";
import type { SceneBuilder } from "../../motion/scene";
import { typeText } from "../../motion/text";
import { composerDraft } from "../../replicas/shell/composer";
import { childSession } from "../../replicas/studio/child-session";
import { composerMenu } from "../../replicas/studio/composer-menu";
import { studioWindow } from "../../replicas/studio/studio";
import { subagentCard } from "../../replicas/transcript/subagent-card";
import { modelKey } from "../../sample/models";
import { TEST_PATH } from "../../sample/studio";
import {
  BUILDER_NAV,
  FILES_BEFORE,
  FIRST_FRAME,
  MESSAGE,
  PARENT,
  PREVIEW,
  QUERY,
  REVIEWER,
  RUN,
  USED_BEFORE,
} from "./sample";

/**
 * One agent asks an agent of another runtime for help. The visitor mentions a Claude model in a
 * message to the Codex Builder, and asks for a review of the uncommitted changes. The Builder starts
 * the subagent and writes the tests at the same time. The visitor opens the card and reads the
 * review in the right panel. The run ends, its dot turns green, and the Builder gets the result:
 * it fixes the line and tells what the review found. The run time of the card is a time lapse.
 * The markup holds the last frame.
 */
export const build: SceneBuilder = (scene) => {
  const studio = studioWindow(scene);
  const { root, rows, cursor, panels } = studio;
  const row = (id: string): HTMLElement => must(studio.track, `[data-row="${id}"]`);
  const composer = composerDraft(scene, root);
  const before = must(composer.editor, '[data-piece="before"]');
  const mention = must(composer.editor, '[data-piece="model"]');
  const all = composerMenu(root, "all");
  const models = composerMenu(root, "models");
  const picked = must(root, `[data-model-option="${modelKey(REVIEWER)}"]`);
  const card = subagentCard(scene, row("card"));
  const child = childSession(scene, root);

  // Start: the Builder is idle, and the Diffs tab lists its three changed files.
  studio.apply(FIRST_FRAME);
  child.close();
  card.starting();
  panels.showFiles(FILES_BEFORE);
  panels.setUncommitted(FILES_BEFORE.length);

  // The visitor clicks the composer and types. A bare @ lists the sessions of the task and files,
  // and the query lists the Claude models.
  const focused = cursor.click(() => composer.editor, 0.4, 0.8);
  scene.at(focused, () => before.toggleAttribute("data-typing", true));
  composer.draft(focused + 0.3);
  composer.ready(focused + 0.3);
  const asked = typeText(scene, before, `${MESSAGE.before}@`, focused + 0.3, {
    charsPerSecond: 14,
  });
  scene.at(asked, () => all.open());
  scene.mark("menu", asked);
  const querying = asked + 0.4;
  const queried = typeText(scene, before, QUERY, querying, {
    charsPerSecond: 11,
    prefix: `${MESSAGE.before}@`,
    onText: () => {
      all.close();
      models.open();
    },
  });

  // The visitor picks the first model. Its icon and its name take the place of the query.
  const chosen = cursor.click(() => picked, queried + 0.3, 0.7);
  scene.at(chosen, () => {
    models.close();
    before.textContent = MESSAGE.before;
    before.removeAttribute("data-typing");
    mention.hidden = false;
    composer.typed.toggleAttribute("data-typing", true);
  });
  scene.mark("picked", chosen);
  const written = typeText(scene, composer.typed, MESSAGE.after, chosen + 0.35, {
    charsPerSecond: 36,
  });

  // Send posts the message, with the model as it shows in the draft. The Builder starts to work.
  const sent = cursor.click(() => composer.button, written + 0.15, 0.6);
  composer.send(sent);
  scene.at(sent, () => {
    before.textContent = "";
    mention.hidden = true;
  });
  studio.patch(sent, { activity: "working" });
  studio.sessions.update(BUILDER_NAV, sent, { tone: "in_progress", running: true });
  rows.show(row("message"), sent + 0.1);
  scene.mark("sent", sent);

  // The card shows as soon as the Builder starts the run. The run gets its session a moment later.
  const started = rows.show(row("card"), sent + 0.8);
  const running = started + 0.45;
  scene.mark("card", started);

  // The Builder does not wait: it adds the test file, which lands in the Diffs tab, and runs it.
  const tests = rows.tool(row("tests"), running + 0.25, 0.3);
  panels.landFile(TEST_PATH, tests);
  const endTests = rows.start(row("run"), tests + 0.2);

  // The visitor opens the card. The tab shows the prompt of the Builder and the work so far.
  const onCard = cursor.point(() => card.open, running + 0.55, 0.8);
  scene.at(onCard - 0.1, () => card.hover(true));
  const opened = cursor.click(() => card.open, onCard + 0.1, 0.05);
  child.open(opened);
  studio.patch(opened, { focus: "panel" });
  scene.mark("opened", opened);
  scene.at(opened + 0.7, () => card.hover(false));
  cursor.hide(opened + 0.45);
  rows.show(child.row("prompt"), sent + 0.9);
  rows.show(child.row("child-diff"), running + 0.5);
  rows.tool(child.row("child-read"), opened + 0.3, 0.45);
  const finished = rows.say(child.row("reply"), opened + 1, 22);
  endTests(finished - 0.6);

  // The run ends with the reply: the dots turn green, and the card shows the start of the reply.
  card.run(running, { at: finished, seconds: RUN.seconds, reply: PREVIEW });
  scene.at(finished, () => child.setState("done"));
  scene.mark("finished", finished);
  studio.patch(finished + 0.3, { focus: "chat" });

  // The Builder has the result. It fixes the line, runs the tests again, and answers.
  const fixed = rows.tool(row("fix"), finished + 0.9, 0.2);
  const covered = rows.tool(row("cover"), fixed + 0.15, 0.2);
  const again = rows.tool(row("rerun"), covered + 0.15, 0.5);
  const ended = rows.say(row("result"), again + 0.25, 30);
  studio.patch(ended, { activity: "idle" });
  studio.context(PARENT, USED_BEFORE, sent, ended);
  studio.sessions.update(BUILDER_NAV, ended, { tone: "done", running: false, time: "now" });
  scene.mark("result", ended);
  scene.endAt(ended + 2.5);
};
