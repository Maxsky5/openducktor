import { must } from "../../motion/dom";
import type { SceneBuilder } from "../../motion/scene";
import { modelPicker } from "../../replicas/models/model-picker";
import { modelTrigger } from "../../replicas/models/model-trigger";
import { quickEffort } from "../../replicas/models/quick-effort";
import { composerActivity, composerDraft, contextMeter } from "../../replicas/shell/composer";
import { pointer } from "../../replicas/shell/cursor";
import { sessionList } from "../../replicas/shell/nav-list";
import { handoffNotice } from "../../replicas/transcript/handoff";
import { follow, transcript } from "../../replicas/transcript/rows";
import { tooltip } from "../../replicas/ui/tip";
import { modelKey, RUNTIME_LABELS } from "../../sample/models";
import { contextUse } from "../../sample/sessions";
import { BUILD_CALLS, BUILD_TURN, CLAUDE, CODEX, ENTRY, START_NAV, TARGET } from "./sample";

/** Seconds that a call of the agent runs. The scene plays the work of the agent as a time lapse. */
const CALL = 0.3;

/** Seconds from the end of a call to the next call. */
const BETWEEN_CALLS = 0.1;

/** Seconds from the send to the first message of the new harness: the host starts the session. */
const HANDING_OFF = 0.8;

/** Seconds that the last frame holds before the loop ends. */
const HOLD = 2.6;

/**
 * A session moves from Codex to Claude. The visitor opens the model picker of the composer, selects
 * Claude in the rail, and selects the effort High in the row of Lyra 3, which closes the picker.
 * The notice names the two models and what the send shares. The visitor types the next message and
 * sends it. The transcript marks the handoff, the composer and the sidebar take the Claude icon,
 * and Claude builds the plan of Codex. The markup holds the last frame.
 */
export const build: SceneBuilder = (scene) => {
  const root = must(scene.stage, "[data-root]");
  const row = (name: string): HTMLElement => must(root, `[data-row="${name}"]`);
  const triggerElement = must(root, "[data-model-trigger]");
  const trigger = modelTrigger(triggerElement);
  const pickerElement = must(root, "[data-picker]");
  const picker = modelPicker(scene, pickerElement);
  const effort = quickEffort(scene, pickerElement, modelKey(TARGET));
  const notice = handoffNotice(scene, root);
  const composer = composerDraft(scene, root);
  const setActivity = composerActivity(root);
  const meterElement = must(root, "[data-meter]");
  const setUse = contextMeter(meterElement);
  const sessions = sessionList(scene, root);
  const rows = transcript(scene, root);
  const cursor = pointer(scene, root);
  const tip = tooltip(scene, root);
  const planTurn = must(root, '[data-turn="plan"]');

  // Start: the turn of Codex is done. The picker and the notice are closed.
  root.dataset.runtime = CODEX.runtime;
  planTurn.removeAttribute("data-earlier");
  sessions.place(START_NAV);
  trigger.set(CODEX);
  setUse(contextUse(CODEX));
  setActivity("idle");
  picker.reset(CODEX.runtime, modelKey(CODEX));
  effort.reset();
  notice.reset();
  follow(scene, must(root, "[data-track]"));

  // 1. The visitor opens the model picker of the composer. It opens on Codex, the runtime of the
  //    session. The visitor selects Claude in the rail, whose tooltip names it.
  const opened = cursor.click(() => triggerElement, 0.5, 0.8);
  scene.at(opened, () => triggerElement.toggleAttribute("data-open", true));
  picker.open(opened + 0.05);
  scene.mark("open", opened);
  const onRail = cursor.point(() => picker.rail(CLAUDE.runtime), opened + 0.55, 0.6);
  scene.at(onRail + 0.08, () =>
    tip.show(picker.rail(CLAUDE.runtime), RUNTIME_LABELS[CLAUDE.runtime], "right"),
  );
  const listed = cursor.click(() => picker.rail(CLAUDE.runtime), onRail + 0.35, 0);
  scene.at(listed, () => tip.hide());
  picker.show(CLAUDE.runtime, listed + 0.05);
  scene.mark("claude", listed);

  // 2. The pointer goes along the row of Lyra 3, which shows its effort bars. A click on the bar of
  //    High selects the model with that effort and closes the picker. The notice opens above the
  //    composer, and the trigger shows Claude.
  const travel = 0.8;
  const left = listed + 0.5;
  const onBar = cursor.point(() => effort.bar(CLAUDE.effort), left, travel);
  effort.enter(left + travel * 0.4);
  effort.preview("medium", left + travel * 0.86);
  effort.preview(CLAUDE.effort, left + travel * 0.92);
  const picked = cursor.click(() => effort.bar(CLAUDE.effort), onBar + 0.3, 0);
  scene.at(picked + 0.05, () => {
    triggerElement.removeAttribute("data-open");
    trigger.set(CLAUDE);
  });
  picker.close(picked + 0.05);
  notice.show(picked + 0.12);
  scene.mark("notice", picked);

  // 3. The visitor reads the notice, then types the next message and sends it. The draft stays, and
  //    the notice shows that the host sends the handoff.
  const focused = cursor.click(() => composer.editor, picked + 1.3, 0.8);
  composer.focus(focused);
  const written = composer.type(BUILD_TURN.message, focused + 0.25, 26);
  const sent = cursor.click(() => composer.button, written + 0.25, 0.7);
  notice.send(sent + 0.05);
  scene.at(sent + 0.05, () => {
    composer.button.removeAttribute("data-ready");
    composer.typed.removeAttribute("data-typing");
    triggerElement.toggleAttribute("data-disabled", true);
  });
  scene.mark("send", sent);
  cursor.hide(sent + 0.35);

  // 4. Claude has the message. The transcript marks the handoff above it, the composer empties, and
  //    the session runs on Claude in the sidebar. The new session has no context use yet.
  const moved = sent + 0.05 + HANDING_OFF;
  notice.settle(moved);
  composer.send(moved);
  rows.show(row("marker"), moved);
  rows.show(row("build-message"), moved);
  scene.at(moved, () => {
    root.dataset.runtime = CLAUDE.runtime;
    planTurn.toggleAttribute("data-earlier", true);
    triggerElement.removeAttribute("data-disabled");
    meterElement.hidden = true;
    setActivity("working");
  });
  sessions.update(ENTRY.id, moved, { runtime: CLAUDE.runtime, running: true });
  scene.mark("moved", moved);

  // 5. Claude reads the sync client, writes the queue and its tests, and runs them.
  let time = moved + 1;
  for (const { id } of BUILD_CALLS) time = rows.tool(row(id), time, CALL) + BETWEEN_CALLS;
  scene.at(moved + 1.4, () => setUse(contextUse(CLAUDE, CLAUDE.used * 0.6)));
  const done = rows.say(row("build-reply"), time + 0.2);
  scene.at(done, () => {
    setActivity("idle");
    setUse(contextUse(CLAUDE));
  });
  sessions.update(ENTRY.id, done, { running: false, time: "now" });
  scene.mark("done", done);
  scene.endAt(done + HOLD);
};
