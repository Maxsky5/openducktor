import { must } from "../../motion/dom";
import { growIn, shrinkOut } from "../../motion/effects";
import type { SceneBuilder } from "../../motion/scene";
import { arrivals } from "../../replicas/mobile/arrivals";
import { composerDraft } from "../../replicas/mobile/draft";
import { finger } from "../../replicas/mobile/finger";
import { rail } from "../../replicas/mobile/rail";
import { toolRuns } from "../../replicas/mobile/tool-runs";
import { workflowCards } from "../../replicas/mobile/workflow-card";
import { composerActivity } from "../../replicas/shell/composer";
import { sessionList } from "../../replicas/shell/nav-list";
import { requestStack } from "../../replicas/studio/requests";
import { follow, transcript } from "../../replicas/transcript/rows";
import { type Activity, ROLES } from "../../replicas/vocabulary";
import { ACTIONS, BUILDER_ENTRY, MESSAGE, NAV, PHONE_RAIL, TONES } from "./sample";
import type { AnywhereTemplate } from "./view";

/** The rows that come in while the scene plays. The tool runs show their calls as they come. */
const LATER_ROWS = ["passed", "message", "fixed", "answer"];

/** The separators that the phone shows when a turn ends. */
const SEPARATORS = ["passed-worked", "answer-worked"];

/** Seconds that the visitor reads the request before the tap. */
const READ_REQUEST = 2.6;

/** Seconds from a tap on the phone to the change on the computer, through the host. */
const HOST = 0.08;

/**
 * One session on two screens. The Builder asks to run the tests, and the request docks on the
 * computer and on the phone in the same moment. The visitor approves it on the phone, and it goes
 * from both. The tests run, and the reply streams on both. Then the visitor sends a message from
 * the phone: the computer shows it, and both follow the edits, the tests, and the answer. The
 * computer has no pointer, because the visitor uses only the phone. The markup holds the last
 * frame.
 */
export const build: SceneBuilder<AnywhereTemplate> = (scene) => {
  const root = must(scene.stage, "[data-root]");
  const desktop = must(root, "[data-desktop]");
  const phone = must(root, '[data-screen="session"]');
  const rows = { desktop: transcript(scene, desktop), phone: arrivals(scene, phone) };
  const phoneRuns = toolRuns(scene, phone);
  const cards = workflowCards(scene, phone);
  const requests = requestStack(scene, desktop);
  const sessions = sessionList(scene, desktop);
  const draft = composerDraft(scene, phone);
  const { tap } = finger(scene, root);
  const setDesktopActivity = composerActivity(desktop);
  const setPhoneActivity = composerActivity(phone);
  const setPhoneRail = rail(phone);
  const card = must(phone, '[data-request="permission"]');
  const action = must(desktop, "[data-split]");
  const desktopRow = (id: string): HTMLElement => must(desktop, `[data-row="${id}"]`);
  const phoneRow = (id: string): HTMLElement => must(phone, `[data-row="${id}"]`);
  follow(scene, must(desktop, "[data-track]"));

  /** The state of the session on both screens: the composer, the rail, and the quick action. */
  const show = (activity: Activity): void => {
    setDesktopActivity(activity);
    setPhoneActivity(activity);
    for (const [index, role] of ROLES.entries()) {
      const tone = TONES[activity][index];
      if (!tone) throw new Error(`The workflow rail has no step ${role}.`);
      must(desktop, `[data-step="${role}"]`).dataset.tone = tone;
      setPhoneRail(role, PHONE_RAIL[activity][role]);
    }
    action.toggleAttribute("data-disabled", activity !== "idle");
  };

  /** A call that runs on both screens for `seconds`. Returns the end time. */
  const call = (id: string, at: number, seconds: number): number => {
    rows.desktop.tool(desktopRow(id), at, seconds);
    return phoneRuns.call(id, at, seconds);
  };

  /** The reply `id` streams on both screens, and the run before it folds. Returns the end time. */
  const say = (id: string, at: number, run?: string): number => {
    rows.desktop.say(desktopRow(id), at);
    if (run) phoneRuns.fold(run, at);
    return rows.phone.say(phoneRow(id), at);
  };

  /** The turn ends on both screens with the reply `id`. */
  const end = (id: string, at: number): void => {
    scene.at(at, () => {
      show("idle");
      phoneRow(`${id}-worked`).hidden = false;
    });
    sessions.update(BUILDER_ENTRY.id, at, { running: false, tone: "done", time: "now" });
  };

  // Start: the Builder works, and both screens show the same transcript.
  sessions.place([BUILDER_ENTRY, ...NAV.slice(1)]);
  show("working");
  for (const id of LATER_ROWS) phoneRow(id).hidden = true;
  for (const id of SEPARATORS) phoneRow(id).hidden = true;
  phoneRuns.later("test", "keys", "cases", "retest");
  cards.later("completed");
  must(action, "[data-action]").textContent = ACTIONS.build;

  // The Builder asks to run the tests. The host sends the request to every client at once.
  const asked = 1;
  const docked = requests.dock("approval", asked);
  scene.at(asked, () => {
    show("waiting");
    card.hidden = false;
    scene.run(growIn(card, 0.35));
  });
  sessions.update(BUILDER_ENTRY.id, asked, { attention: "Permission", unread: true });
  scene.mark("request", asked);

  // The visitor approves it on the phone. The request goes from both screens, and the tests run.
  const approved = tap(() => must(card, '[data-reply="approve_once"]'), asked + READ_REQUEST);
  scene.mark("approve", approved);
  scene.at(approved, () => {
    scene.run(shrinkOut(must(phone, "[data-pending]"), 0.3));
    show("working");
  });
  requests.undock(docked, approved + HOST);
  sessions.update(BUILDER_ENTRY.id, approved + HOST, { attention: undefined, unread: false });
  const tested = call("test", approved + 0.4, 1.5);

  // The Builder completes the build, so the task moves to AI Review and QA can start.
  phoneRuns.fold("tests", tested + 0.3);
  rows.desktop.workflow(desktopRow("completed"), tested + 0.3, 0.4);
  const completed = cards.call("completed", tested + 0.3, 0.4);
  scene.at(completed, () => {
    must(action, "[data-action]").textContent = ACTIONS.review;
  });
  sessions.update(BUILDER_ENTRY.id, completed, { status: "ai_review" });
  const passed = say("passed", completed + 0.3);
  end("passed", passed);

  // The visitor types the next message on the phone. The computer shows it when the phone sends it.
  const focused = tap(() => must(phone, "[data-composer]"), passed + 1);
  const typed = draft.type(MESSAGE.text, focused + 0.2);
  const sent = tap(() => must(phone, "[data-send]"), typed + 0.45);
  draft.send(sent);
  scene.mark("message", sent);
  scene.at(sent, () => show("working"));
  rows.phone.show(phoneRow("message"), sent);
  rows.desktop.show(desktopRow("message"), sent + HOST);
  sessions.update(BUILDER_ENTRY.id, sent + HOST, { running: true, tone: "in_progress" });

  // The Builder edits two files, runs the tests again, and answers on both screens.
  const edited = call("cases", call("keys", sent + 0.9, 0.5) + 0.15, 0.5);
  const fixed = say("fixed", edited + 0.3, "fix");
  const retested = call("retest", fixed + 0.2, 1.5);
  const answered = say("answer", retested + 0.3, "retests");
  end("answer", answered);
  scene.mark("answer", answered);
  scene.endAt(answered + 3.4);
};
