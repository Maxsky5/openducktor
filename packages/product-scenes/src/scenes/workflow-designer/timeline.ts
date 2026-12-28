import { all, must } from "../../motion/dom";
import { fadeIn, pop } from "../../motion/effects";
import type { Scene, SceneBuilder } from "../../motion/scene";
import { EASE } from "../../motion/tokens";
import { composerActivity, composerDraft, contextMeter } from "../../replicas/shell/composer";
import { pointer } from "../../replicas/shell/cursor";
import { sessionList } from "../../replicas/shell/nav-list";
import { toastIn } from "../../replicas/shell/notify";
import { modal } from "../../replicas/studio/modal";
import { DRAFT_TEXT } from "../../replicas/studio/SessionDraft";
import { startupCard } from "../../replicas/studio/startup-card";
import { follow, transcript } from "../../replicas/transcript/rows";
import { designerPanel } from "../../replicas/workflows/designer-panel";
import { workflowFlow } from "../../replicas/workflows/flow";
import { editorHeader } from "../../replicas/workflows/header";
import { outlinePanel } from "../../replicas/workflows/outline";
import { problemsBar } from "../../replicas/workflows/problems-bar";
import { routeText } from "../../replicas/workflows/text";
import { contextUse } from "../../sample/sessions";
import { studioNav } from "../../sample/studio-nav";
import {
  BUTTONS,
  CONTEXT_START,
  EDITS,
  ENTRY,
  FRAMES,
  ISSUE_TYPES,
  LINES,
  MESSAGE,
  MOVED_LINE,
  NEW_LINES,
  NEW_ROUTE,
  NEW_STATE,
  OLD_ROUTE,
  READ_CALL,
  READINESS,
  ROLES,
  SENT_TIME,
  SESSION,
  STARTUP_STEPS,
  STATE_LIST,
  STEPS,
  TEST_CALL,
  WORKFLOW,
} from "./sample";

/** Seconds that the boxes and the lines take to their new places. */
const MOVE = 0.45;

/** Seconds that the visitor reads the dialog before the pointer moves to Publish. */
const READ = 0.6;

/** Seconds that the publication runs before the dialog closes. */
const PUBLISHING = 0.5;

/** Seconds of the end hold on the published workflow. */
const HOLD = 2;

/** The last item of a list that the agent makes longer. */
const lastId = (items: readonly { readonly id: string }[]): string => items.at(-1)?.id ?? "";

/**
 * Ship a change, version 1, is published, and a new chat of the Workflow designer is open next to
 * it. The visitor describes one change. The agent reads the workflow, then each of its calls
 * changes the draft, and the editor shows the change when the call ends: the box of the security
 * review lands and Builder done goes around it, the role joins the element list, and the lines go
 * to their new routes while the failed review draws its way back to the Builder. The draft is
 * ready, and the visitor publishes it. The canvas keeps its viewport, as the editor does for a
 * change of an agent. The markup holds the last frame.
 */
export const build: SceneBuilder = (scene: Scene) => {
  const root = must(scene.stage, "[data-root]");
  const track = must(root, "[data-track]");
  const box = must(root, "[data-composer]");
  const cursor = pointer(scene, root);
  const flow = workflowFlow(root, cursor);
  const header = editorHeader(scene, root);
  const outline = outlinePanel(scene, root);
  const bar = problemsBar(scene, root);
  const panel = designerPanel(scene, root);
  const card = startupCard(scene, root);
  const composer = composerDraft(scene, root);
  const setActivity = composerActivity(root);
  const setContext = contextMeter(must(root, "[data-meter]"));
  const rows = transcript(scene, root);
  const sessions = sessionList(scene, root);
  const publishDialog = modal(scene, root, must(root, "[data-publish-dialog]"));
  const confirm = must(root, "[data-publish-dialog] [data-confirm]");
  const toast = must(root, "[data-toasts] > [data-toast]");
  const row = (id: string): HTMLElement => must(track, `[data-row="${id}"]`);
  const message = row("message");
  const sentTime = must(message, "[data-time]");
  const route = must(root, `[data-outline-row="event:${MOVED_LINE}"] [data-route]`);
  const problem = must(flow.node(NEW_STATE.id), "[data-node-problem]");
  const stateKey = `state:${NEW_STATE.id}`;
  const roleKey = `roles:${lastId(ROLES)}`;
  const stepKey = `steps:${lastId(STEPS)}`;
  const { published, added, routed } = FRAMES;
  follow(scene, track);

  // Start: version 1 is published. The canvas shows its four boxes, and the chat is new.
  for (const [id, at] of Object.entries(published.positions)) flow.place(id, at);
  for (const [id, next] of Object.entries(published.routes)) flow.route(id, next);
  flow.node(NEW_STATE.id).hidden = true;
  for (const id of NEW_LINES) flow.showLine(id, false);
  header.reset(WORKFLOW.version);
  outline.reset([stateKey, roleKey, stepKey], {
    states: STATE_LIST.length - 1,
    transitions: LINES.length - NEW_LINES.length,
    buttons: BUTTONS,
    roles: ROLES.length - 1,
    steps: STEPS.length - 1,
    issueTypes: ISSUE_TYPES,
  });
  for (const id of NEW_LINES) must(root, `[data-outline-row="event:${id}"]`).hidden = true;
  route.textContent = routeText(OLD_ROUTE);
  bar.reset(READINESS.published);
  panel.reset();
  card.reset();
  message.hidden = true;
  message.toggleAttribute("data-pending", true);
  sentTime.textContent = DRAFT_TEXT.sending;
  setContext({ percent: 0, tokens: 0 });
  setActivity("idle");
  toast.hidden = true;
  sessions.place(studioNav({ ...ENTRY, later: true }));
  scene.mark("published", 0.1);

  // 1. The visitor describes the change in one message.
  const focused = cursor.click(() => composer.editor, 0.35, 0.75);
  composer.focus(focused);
  const typed = composer.type(MESSAGE, focused + 0.2, 40);
  cursor.textBeam(focused - 0.2, typed + 0.15);
  scene.mark("typed", typed);
  const sent = cursor.click(() => composer.button, typed + 0.15, 0.55);
  scene.mark("sent", sent);

  // 2. The first message starts a session in the current checkout. The startup card shows its
  //    steps, then folds when the session is ready.
  composer.send(sent);
  panel.send(sent);
  card.show(sent + 0.03);
  scene.at(sent, () => {
    box.toggleAttribute("data-starting", true);
    message.hidden = false;
    scene.run(fadeIn(message, 0.18, EASE.glide));
  });
  sessions.update(ENTRY.id, sent + 0.1, { running: true });
  cursor.hide(sent + 0.5);
  let ready = sent + 0.12;
  for (const { id } of STARTUP_STEPS) ready = card.runStep(id, ready, 0.26);
  card.ready(ready);
  panel.open(MESSAGE, ready);
  scene.at(ready, () => {
    box.removeAttribute("data-starting");
    message.removeAttribute("data-pending");
    sentTime.textContent = SENT_TIME;
    setActivity("working");
    setContext(contextUse(SESSION, CONTEXT_START));
  });
  scene.mark("working", ready);

  // 3. The agent reads the workflow, then adds the state. Its box takes the place of Human review,
  //    which moves down with Done, and Builder done goes around it: no task can reach it yet.
  const read = rows.tool(row(READ_CALL.id), ready + 0.25, 0.4);
  const stated = rows.workflow(row(EDITS.states.id), read + 0.25, 0.55);
  scene.mark("state", stated);
  header.draftFromHost(stated);
  bar.show(READINESS.warning, stated);
  outline.add(stateKey, stated);
  scene.at(stated, () => {
    for (const id of ["human_review", "closed"] as const)
      scene.run(flow.glide(id, added.positions[id], MOVE));
    scene.run(flow.morph(MOVED_LINE, added.routes[MOVED_LINE], MOVE));
    scene.run(flow.morph("approve", added.routes.approve, MOVE));
    outline.setCount("states", STATE_LIST.length);
    outline.setProblem(stateKey, true);
  });
  scene.at(stated + MOVE * 0.75, () => {
    const landed = flow.node(NEW_STATE.id);
    flow.place(NEW_STATE.id, added.positions[NEW_STATE.id]);
    problem.hidden = false;
    landed.hidden = false;
    scene.run(flow.appear(landed, { scale: 0.92, duration: 0.35, ease: EASE.land }));
  });

  // 4. The agent creates the role and gives it a step. The element list shows both.
  const created = rows.workflow(row(EDITS.role.id), stated + 0.95, 0.4);
  const stepped = rows.workflow(row(EDITS.steps.id), created + 0.25, 0.45);
  scene.mark("role", stepped);
  outline.add(roleKey, stepped);
  outline.add(stepKey, stepped);
  scene.at(stepped, () => {
    outline.setCount("roles", ROLES.length);
    outline.setCount("steps", STEPS.length);
  });

  // 5. The agent routes the task through the review. Builder done folds into a straight line to the
  //    new state, then the two results of the review draw their lines, and the draft is ready.
  const linked = rows.workflow(row(EDITS.transitions.id), stepped + 0.55, 0.55);
  scene.mark("transitions", linked);
  scene.at(linked, () => {
    for (const id of [NEW_STATE.id, "human_review", "closed"] as const)
      scene.run(flow.glide(id, routed.positions[id], MOVE));
    scene.run(flow.morph(MOVED_LINE, routed.routes[MOVED_LINE], MOVE));
    scene.run(flow.morph("approve", routed.routes.approve, MOVE));
    route.textContent = routeText(NEW_ROUTE);
    problem.hidden = true;
    outline.setProblem(stateKey, false);
    outline.setCount("transitions", LINES.length);
  });
  bar.show(READINESS.ready, linked);
  NEW_LINES.forEach((id, index) => {
    const at = linked + MOVE * 0.8 + index * 0.4;
    outline.add(`event:${id}`, linked);
    scene.at(at, () => scene.run(flow.grow(id, routed.routes[id])));
  });

  // 6. The agent tests the draft and ends its turn.
  const tested = rows.tool(row(TEST_CALL.id), linked + 1.3, 0.45);
  const ended = rows.say(row("answer"), tested + 0.2, 30);
  scene.at(ended, () => {
    setActivity("idle");
    setContext(contextUse(SESSION));
  });
  sessions.update(ENTRY.id, ended, { running: false, time: "now" });
  scene.mark("ready", ended);

  // 7. The visitor publishes the draft. The dialog offers to move the task on version 1.
  const publishing = cursor.click(
    () => must(header.publish, "[data-publish-button]"),
    ended + 0.45,
    0.85,
  );
  scene.mark("publish", publishing);
  publishDialog.open(publishing + 0.05);
  const confirmed = cursor.click(() => confirm, publishing + 0.3 + READ, 0.55);
  scene.at(confirmed + 0.05, () => confirm.toggleAttribute("data-busy", true));

  // 8. The dialog closes, and the editor opens version 2 in the same viewport. The status dot pops,
  //    and the toast confirms the publication.
  const done = confirmed + PUBLISHING;
  publishDialog.close(done);
  const opened = done + 0.15;
  scene.mark("published-again", opened);
  header.published(opened, WORKFLOW.version + 1);
  bar.show(READINESS.published, opened);
  scene.at(opened, () => {
    for (const dot of all(root, "[data-version-dot]")) scene.run(pop(dot, 1.6));
    toast.hidden = false;
    scene.run(toastIn(toast));
  });
  cursor.hide(done + 0.2);
  scene.endAt(opened + HOLD);
};
