import { must } from "../../motion/dom";
import { offsetIn } from "../../motion/offset";
import type { SceneBuilder } from "../../motion/scene";
import { EASE } from "../../motion/tokens";
import { composerActivity, composerDraft, contextMeter } from "../../replicas/shell/composer";
import { pointer } from "../../replicas/shell/cursor";
import { sessionList } from "../../replicas/shell/nav-list";
import { modal } from "../../replicas/studio/modal";
import { publishPreview } from "../../replicas/transcript/html-preview";
import { follow, transcript } from "../../replicas/transcript/rows";
import { contextUse } from "../../sample/sessions";
import { between, presetWeights } from "./ranking";
import { rankingPage } from "./ranking-page";
import {
  ENTRY,
  FIRST_USED,
  type HtmlPreviewTemplate,
  OTHERS,
  SECOND,
  SESSION,
  TUNED,
} from "./sample";

/** Seconds that the visitor drags the slider, and that the hand still holds it at the end. */
const DRAG = 2.4;
const HOLD = 0.15;

/**
 * An agent answers with an interactive page. The visitor asks to try the weights of the search
 * ranking. The agent writes the page, and the page takes the place of its tool line in the
 * transcript. The visitor drags the slider of the title match, and the note How sync works climbs
 * to the first place. Then the visitor opens the page in full screen. The page loads again there,
 * with the current weights, and the visitor selects the preset Recent first. The markup holds the
 * frame after the drag.
 */
export const build: SceneBuilder<HtmlPreviewTemplate> = (scene) => {
  const root = must(scene.stage, "[data-root]");
  const row = (name: string): HTMLElement => must(root, `[data-row="${name}"]`);
  const composer = composerDraft(scene, root);
  const setActivity = composerActivity(root);
  const setContext = contextMeter(must(root, "[data-meter]"));
  const sessions = sessionList(scene, root);
  const rows = transcript(scene, root);
  const cursor = pointer(scene, root);
  const inline = rankingPage(scene, must(row("preview"), "[data-ranking]"));
  const fullScreen = must(row("preview"), "[data-full-screen]");
  const view = modal(scene, root, scene.template("full-screen"), { attach: true });
  const large = rankingPage(scene, must(view.box, "[data-ranking]"));
  const current = presetWeights("current");
  follow(scene, must(root, "[data-track]"));

  // Start: the agent explained the score in the first turn. The page opens with the weights of the
  // code.
  sessions.place([{ ...ENTRY, time: "now" }, ...OTHERS]);
  setActivity("idle");
  setContext(contextUse(SESSION, FIRST_USED));
  inline.reset(current);
  inline.press(0, "current");

  // The visitor asks for a way to try the weights.
  const focused = cursor.click(() => composer.editor, 0.35, 0.7);
  composer.focus(focused);
  const written = composer.type(SECOND.message, focused + 0.2, 34);
  const sent = cursor.click(() => composer.button, written + 0.15, 0.55);
  scene.mark("sent", sent);
  composer.send(sent);
  scene.at(sent, () => setActivity("working"));
  sessions.update(ENTRY.id, sent, { running: true });
  rows.show(row("message"), sent + 0.1);

  // The agent writes the page. The page takes the place of its tool line and draws its bars.
  const said = rows.say(row("intro"), sent + 0.6);
  const ready = publishPreview(scene, rows, row("preview"), said + 0.15, {
    running: 0.75,
    loading: 1.2,
    ready: 1.45,
  });
  scene.mark("page", ready);
  inline.draw(ready);
  const ended = rows.say(row("final"), ready + 0.7);
  scene.at(ended, () => {
    setActivity("idle");
    setContext(contextUse(SESSION));
  });
  sessions.update(ENTRY.id, ended, { running: false, time: "now" });

  // The visitor drags the weight of the title match. Each note goes to its new place when its rank
  // changes.
  const thumb = inline.thumb("title");
  const grabbed = cursor.point(() => thumb, ended + 0.2, 0.8) + 0.12;
  scene.at(grabbed, () => thumb.toggleAttribute("data-grabbed", true));
  inline.press(grabbed + 0.1);
  inline.follow(current, TUNED, grabbed, DRAG, EASE.move);
  const released = cursor.drag(
    grabbed,
    DRAG,
    () => {
      const tip = cursor.tip();
      const distance = inline.travel("title") * (TUNED.title - current.title);
      return {
        to: { x: tip.x + distance, y: tip.y },
        ease: EASE.move,
        onMove: (progress) => inline.show(between(current, TUNED, progress)),
        onRelease: () => thumb.removeAttribute("data-grabbed"),
      };
    },
    HOLD,
  );
  scene.mark("drag", grabbed);
  scene.mark("tuned", released);

  // Open full screen shows the page in a large view.
  const pointed = cursor.point(() => fullScreen, released + 1.1, 0.75);
  scene.at(pointed - 0.05, () => fullScreen.toggleAttribute("data-hover", true));
  const opened = cursor.click(() => fullScreen, pointed + 0.2, 0.05);
  view.open(opened + 0.05);
  large.draw(opened + 0.12);
  scene.at(opened + 0.3, () => fullScreen.removeAttribute("data-hover"));
  scene.mark("full-screen", opened + 0.3);

  // One preset moves the three weights at once, and the note of today wins.
  const preset = large.preset("recent");
  const onPreset = cursor.point(() => preset, opened + 1, 0.75);
  scene.at(onPreset - 0.05, () => preset.toggleAttribute("data-hover", true));
  const chosen = cursor.click(() => preset, onPreset + 0.15, 0.05);
  const settled = large.choose("recent", current, chosen);
  scene.mark("preset", chosen);
  const aside = cursor.point(
    () => {
      const place = offsetIn(preset, root);
      return { x: place.x + preset.offsetWidth * 1.9, y: place.y + preset.offsetHeight * 0.6 };
    },
    chosen + 0.35,
    0.6,
  );
  scene.at(chosen + 0.4, () => preset.removeAttribute("data-hover"));
  scene.endAt(Math.max(aside, settled) + 1.9);
};
