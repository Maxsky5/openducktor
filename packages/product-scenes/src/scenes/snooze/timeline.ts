import { must } from "../../motion/dom";
import { pop } from "../../motion/effects";
import type { SceneBuilder } from "../../motion/scene";
import { pointer } from "../../replicas/shell/cursor";
import { sessionList } from "../../replicas/shell/nav-list";
import { toastIn } from "../../replicas/shell/notify";
import { snoozeMenu } from "../../replicas/shell/snooze-menu";
import { follow, transcript } from "../../replicas/transcript/rows";
import { BUILDER, CALLS, PICKED, type SnoozeTemplate, START_NAV } from "./sample";

/** Seconds that the visitor reads the menu before the pointer moves to a choice. */
const READ = 0.65;

/** Seconds that the Builder sleeps in the scene before it asks its question. */
const SLEEP = 2.6;

/** Seconds of the end hold on the question. */
const HOLD = 3.4;

/**
 * Snooze a session. A Builder runs at the top of the sidebar, but the visitor works in a chat. The
 * visitor points to the row of the Builder, selects the alarm clock in place of its time, and
 * picks Tomorrow. The row glides down to Snoozed, where it still runs, and the chat moves up. Then
 * the Builder asks a question: it wakes before its time, its row glides up to Needs you, and a
 * notification shows the question. The agent of the chat works the whole time. The markup holds
 * the last frame.
 */
export const build: SceneBuilder<SnoozeTemplate> = (scene) => {
  const root = must(scene.stage, "[data-root]");
  const track = must(root, "[data-track]");
  const toast = must(root, "[data-toasts] > [data-toast]");
  const cursor = pointer(scene, root);
  const sessions = sessionList(scene, root);
  const rows = transcript(scene, root);
  const row = (id: string): HTMLElement => must(track, `[data-row="${id}"]`);
  const builder = (): HTMLElement => sessions.row(BUILDER.id);
  const menu = snoozeMenu(scene, root, cursor, builder, scene.template("menu"));
  follow(scene, track);

  // Start: the Builder runs at the top of Running, and the agent of the chat searches the code.
  sessions.place(START_NAV.entries);
  toast.hidden = true;
  scene.mark("running", 0.1);

  // The agent of the chat works behind the story: it reads, tests, and tells what it found.
  const [search, ...calls] = CALLS;
  if (search) rows.running(row(search.id))(0.7);
  let work = 1.1;
  for (const { id } of calls) work = rows.tool(row(id), work, 0.9) + 0.35;

  // 1. The pointer comes over the row of the Builder. The alarm clock takes the place of the slot
  //    at the end of the row, and a click opens the choices with their wake times.
  const opened = menu.open(0.5, 0.9, 0.4);
  scene.mark("menu", opened);
  const picked = menu.pick(PICKED.choice, opened + READ, 0.55);
  scene.mark("snoozed", picked);

  // 2. The row glides down to Snoozed with the time until it wakes, and the chat moves up. The
  //    Builder still runs. The pointer goes back to the chat.
  const moved = picked + 0.1;
  sessions.update(BUILDER.id, moved, { snooze: { left: PICKED.left } });
  cursor.point(() => must(root, "[data-composer]"), moved + 0.3, 0.8);
  cursor.hide(moved + 1.2);
  rows.say(row("finding"), Math.max(work, moved + 0.9), 14);

  // 3. The Builder asks a question. It wakes at once: its row glides up to Needs you with the
  //    Question badge, and the notification shows the question.
  const asked = moved + SLEEP;
  scene.mark("asked", asked);
  sessions.update(BUILDER.id, asked, { snooze: undefined, attention: "Question" });
  scene.at(asked + 0.3, () => scene.run(pop(must(builder(), "[data-nav-attention]"), 1.12)));
  scene.at(asked + 0.15, () => {
    toast.hidden = false;
    scene.run(toastIn(toast));
  });
  scene.endAt(asked + HOLD);
};
