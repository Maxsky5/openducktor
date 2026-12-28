// The session list of Sidebar.tsx and SidebarCollapsed.tsx, and the badges of the workspace
// rail. The read model of the product regroups a session when it changes: a session that needs
// you goes to Needs you, a snoozed one goes to Snoozed, a running one goes to Running, and the
// others go to Recent. The scenes change the entries, and the list and the rail follow them. As
// session-navigation-presence.tsx in packages/frontend, an entry that changes its group moves to
// its new place above the other rows, and the other rows and the group headers slide to their new
// places. A new entry fades in when its space is open, and an entry that leaves fades out and takes
// no space.
import { all, data, must } from "../../motion/dom";
import { SESSION_LIST_MOTION as MOTION } from "@openducktor/theme/session-list-motion";
import { fadeIn, pop } from "../../motion/effects";
import { gsap } from "../../motion/gsap";
import { offsetIn } from "../../motion/offset";
import { EASE } from "../../motion/tokens";
import type { Scene } from "../../motion/scene";
import { WORKSPACES } from "../../sample/workspace";
import { statusPillLabel } from "../vocabulary";
import {
  DRAFT_LABELS,
  type NavEntry,
  type NavGroupId,
  type NavPatch,
  navDot,
  navGroup,
  navGroupViews,
  navTime,
  navTone,
  navUnread,
  railBadges,
} from "./nav";

/** The state of an entry while it moves to another group. The replica CSS lifts it. */
const MOVING = "data-nav-moving";

const part = (item: HTMLElement, hook: string): HTMLElement | null => {
  const found = item.querySelector(`[data-${hook}]`);
  return found instanceof HTMLElement ? found : null;
};

/**
 * Shows the state of `entry` on its element. The collapsed sidebar shows only the dot and the icon.
 */
function render(item: HTMLElement, entry: NavEntry): void {
  must(item, "[data-nav-dot]").dataset.dot = navDot(entry);
  const icon = must(item, "[data-nav-icon]");
  const tone = navTone(entry);
  if (tone) icon.dataset.tone = tone;
  else delete icon.dataset.tone;
  if (entry.draft) icon.dataset.draft = entry.draft;
  else delete icon.dataset.draft;
  must(item, "[data-nav-row]").toggleAttribute("data-selected", entry.selected ?? false);
  must(item, "[data-nav-row]").toggleAttribute("data-unread", navUnread(entry));
  must(item, "[data-nav-row]").toggleAttribute("data-snoozed", Boolean(entry.snooze));
  const status = part(item, "nav-status");
  if (status) {
    status.hidden = !entry.status;
    if (entry.status) {
      status.dataset.status = entry.status;
      status.textContent = statusPillLabel(entry.status, true);
    }
  }
  const draft = part(item, "nav-draft");
  if (draft) {
    draft.hidden = !entry.draft;
    if (entry.draft) {
      draft.dataset.draft = entry.draft;
      draft.textContent = DRAFT_LABELS[entry.draft];
    }
  }
  const title = part(item, "nav-title");
  if (title) title.textContent = entry.title;
  for (const runtime of all(item, "[data-nav-runtime]"))
    runtime.hidden = data(runtime, "navRuntime") !== entry.runtime;
  const attention = part(item, "nav-attention");
  if (attention) {
    attention.hidden = !entry.attention;
    attention.textContent = entry.attention ?? "";
  }
  const time = part(item, "nav-time");
  if (time) {
    const shown = navTime(entry);
    time.hidden = !shown;
    time.textContent = shown ?? "";
  }
  const commands = part(item, "nav-commands");
  if (commands) commands.hidden = !entry.commands;
}

/** The parts that a session list adds to the list of the sidebar. */
export type SessionListHooks = {
  /** Shows the badges that count the entries. The default shows the badges of the workspace rail. */
  badges?: (entries: readonly NavEntry[], animate: boolean) => void;
  /** Shows more of the state of `entry` on its element. */
  render?: (item: HTMLElement, entry: NavEntry) => void;
  /**
   * The list moves an entry and changes a count at once, as the Sessions tab of the mobile app,
   * which has no layout animation.
   */
  instant?: boolean;
};

/** Shows the badges of each workspace tile of the rail in `root`. A badge that turns on pops. */
function workspaceBadges(scene: Scene, root: HTMLElement): Required<SessionListHooks>["badges"] {
  return (entries, animate) => {
    for (const { name } of WORKSPACES) {
      const badges = railBadges(entries, name);
      for (const kind of ["input", "running"] as const) {
        const badge = must(root, `[data-rail-tile="${name}"] [data-rail-badge="${kind}"]`);
        if (badge.hidden !== badges[kind]) continue;
        badge.hidden = !badges[kind];
        if (animate && badges[kind]) scene.run(pop(badge, 1.5));
      }
    }
  };
}

/**
 * The session list in `root`, such as the sidebar, and the steps that change it. The scenes find
 * its parts only in `root`.
 */
export function sessionList(scene: Scene, root: HTMLElement, hooks: SessionListHooks = {}) {
  const entries = new Map<string, NavEntry>();
  const element = (id: string): HTMLElement => must(root, `[data-nav-entry="${id}"]`);
  const list = (group: NavGroupId): HTMLElement => must(root, `[data-nav-list="${group}"]`);
  const known = (id: string): NavEntry => {
    const entry = entries.get(id);
    if (!entry) throw new Error(`The session list has no session ${id}.`);
    return entry;
  };
  const show = (item: HTMLElement, entry: NavEntry): void => {
    render(item, entry);
    hooks.render?.(item, entry);
  };

  /**
   * Counts the entries of each group. A changed count pops, and Recent and Snoozed hide when they
   * are empty. The collapsed sidebar has no Snoozed group.
   */
  const recount = (animate: boolean): void => {
    for (const view of navGroupViews([...entries.values()])) {
      const section = root.querySelector(`[data-nav-group="${view.group}"]`);
      if (view.group === "snoozed" && !section && view.count === 0) continue;
      must(root, `[data-nav-group="${view.group}"]`).hidden = view.hidden;
      const count = must(root, `[data-nav-count="${view.group}"]`);
      const value = String(view.count);
      if (count.textContent === value) continue;
      count.textContent = value;
      if (animate) scene.run(pop(count, 1.3));
    }
  };

  const badges = hooks.badges ?? workspaceBadges(scene, root);
  const showBadges = (animate: boolean): void => badges([...entries.values()], animate);

  /**
   * Build time: shows `data` in their groups, in their order, with their state. A later entry and
   * the entries that `data` does not list hide until a step shows them.
   */
  const place = (data: readonly NavEntry[]): void => {
    entries.clear();
    for (const item of all(root, "[data-nav-entry]")) item.hidden = true;
    for (const entry of data) {
      entries.set(entry.id, entry);
      const item = element(entry.id);
      item.hidden = Boolean(entry.later);
      list(navGroup(entry)).append(item);
      show(item, entry);
    }
    recount(false);
    showBadges(false);
  };

  /** The rows and headers that show, at their places in the stage. */
  const places = (): Map<HTMLElement, number> => {
    const shown = all(root, "[data-nav-entry], [data-nav-head]").filter(
      (element) => element.offsetParent !== null,
    );
    return new Map(shown.map((element) => [element, offsetIn(element, scene.stage).y]));
  };

  /** Moves each row and header that shows from its place in `before` to its new place. */
  const slide = (before: Map<HTMLElement, number>, moving?: HTMLElement): void => {
    for (const [element, y] of places()) {
      const from = before.get(element);
      if (from === undefined) {
        if (element.hasAttribute("data-nav-head")) scene.run(enter(element, 0));
        continue;
      }
      const offset = from - y + Number(gsap.getProperty(element, "y"));
      if (Math.abs(offset) < 0.5) continue;
      if (element === moving) element.toggleAttribute(MOVING, true);
      scene.run(
        gsap.fromTo(
          element,
          { y: offset },
          {
            y: 0,
            duration: MOTION.move,
            ease: EASE.chat,
            clearProps: "transform",
            // A later change takes over the move of an element that still moves.
            overwrite: "auto",
            onComplete: () => element.removeAttribute(MOVING),
          },
        ),
      );
    }
  };

  /** Fades in an element whose space is open, on --motion-ease-out as the app. */
  const enter = (element: HTMLElement, delay: number): gsap.core.Tween =>
    fadeIn(element, MOTION.enter, EASE.chat).delay(delay);

  /**
   * A copy of a shown entry at its place, without space. Only the entry keeps the selection, so the
   * copy shows no check.
   */
  const copyAtPlace = (item: HTMLElement): HTMLElement => {
    const copy = item.cloneNode(true);
    if (!(copy instanceof HTMLElement)) throw new Error("The session entry clone failed.");
    copy.removeAttribute("data-nav-entry");
    must(copy, "[data-nav-row]").removeAttribute("data-selected");
    gsap.set(copy, {
      position: "absolute",
      top: item.offsetTop,
      left: item.offsetLeft,
      width: item.offsetWidth,
    });
    return copy;
  };

  const fadeAway = (copy: HTMLElement): void =>
    scene.run(
      gsap.to(copy, {
        autoAlpha: 0,
        duration: MOTION.exit,
        ease: EASE.chat,
        onComplete: () => copy.remove(),
      }),
    );

  /** A copy of a shown entry fades out at its place, so the entry can leave its group. */
  const fadeCopy = (item: HTMLElement): void => {
    const copy = copyAtPlace(item);
    item.replaceWith(copy);
    fadeAway(copy);
  };

  /** Whether the group of an entry is folded, so its list hides. */
  const folded = (item: HTMLElement): boolean => Boolean(item.parentElement?.hidden);

  /**
   * Changes the entry `id` at `at`, and shows it if it hides. When its group changes, it moves
   * from its old place to the top of its new group. A hidden entry fades in at its new place, and
   * so does an entry that leaves a folded group. An entry that goes to a folded group fades out at
   * its old place.
   */
  const update = (id: string, at: number, patch: NavPatch = {}): void =>
    scene.at(at, () => {
      const entry: NavEntry = { ...known(id), ...patch, later: false };
      entries.set(id, entry);
      const item = element(id);
      const group = list(navGroup(entry));
      const listed = !item.hidden;
      const stays = listed && item.parentElement === group;
      const shown = listed && !folded(item);
      const animate = !hooks.instant;
      const before = animate ? places() : null;
      if (animate && shown && group.hidden) fadeCopy(item);
      item.hidden = false;
      show(item, entry);
      if (!stays) group.prepend(item);
      recount(animate);
      showBadges(animate);
      if (!before) return;
      if (!shown && !group.hidden) scene.run(enter(item, MOTION.enterDelay));
      slide(before, shown && !stays ? item : undefined);
    });

  /**
   * Hides the entry `id` at `at`: a closed task leaves the list, and a task that groups its
   * sessions shows only its latest session. A later step can show the entry again.
   */
  const hide = (id: string, at: number): void =>
    scene.at(at, () => {
      const item = element(id);
      if (item.hidden) return;
      entries.set(id, { ...known(id), later: true });
      const group = item.parentElement;
      const before = places();
      fadeCopy(item);
      item.hidden = true;
      group?.append(item);
      recount(true);
      showBadges(true);
      slide(before);
    });

  /**
   * Folds or unfolds `group` at `at`, as a click on its header does. The rows fade out or in, and
   * the groups after it slide to their new places.
   */
  const fold = (group: NavGroupId, isFolded: boolean, at: number): void =>
    scene.at(at, () => {
      const rows = list(group);
      if (rows.hidden === isFolded) return;
      const before = places();
      const items = all(rows, "[data-nav-entry]").filter((item) => !item.hidden);
      const copies = isFolded ? items.map(copyAtPlace) : [];
      rows.after(...copies);
      copies.forEach(fadeAway);
      rows.hidden = isFolded;
      must(root, `[data-nav-group="${group}"]`).toggleAttribute("data-collapsed", isFolded);
      if (!isFolded) for (const item of items) scene.run(enter(item, MOTION.enterDelay));
      slide(before);
    });

  /** The row of the entry `id`, for a click or a tap. */
  const row = (id: string): HTMLElement => must(element(id), "[data-nav-row]");

  return { place, update, hide, fold, row };
}
