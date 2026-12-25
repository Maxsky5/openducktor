import { Component, createRef, Fragment, type ReactElement, type ReactNode } from "react";
import { SESSION_LIST_MOTION } from "@openducktor/theme/session-list-motion";
import type { SessionNavigationGroup } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { MOTION_EASE_OUT } from "@/components/ui/motion";
import { cn } from "@/lib/utils";
import {
  ENTRY_ATTRIBUTE,
  GROUP_ATTRIBUTE,
  MOTION_ATTRIBUTE,
  sessionMotionKey,
} from "./session-motion-attributes";

type SessionGroupId = SessionNavigationGroup["id"];

/** A row that moves to another group passes above the rows and headers that it crosses. */
const LIFT_KEYFRAMES: Keyframe[] = [
  { zIndex: 10, backgroundColor: "var(--color-sidebar)" },
  { zIndex: 10, backgroundColor: "var(--color-sidebar)" },
];
/** A row that moves over the copy of a row that leaves hides that copy. */
const COVER_KEYFRAMES: Keyframe[] = [
  { backgroundColor: "var(--color-sidebar)" },
  { backgroundColor: "var(--color-sidebar)" },
];

const ms = (seconds: number): number => seconds * 1000;

const motionIdOf = (element: Element): string => element.getAttribute(MOTION_ATTRIBUTE) ?? "";
/** The session of a row, or null for a header. */
const entryIdOf = (element: Element): string | null => element.getAttribute(ENTRY_ATTRIBUTE);

/** Reports whether an element shows after the commit, as itself or as the row of its session. */
const staysIn = (shown: ReadonlyMap<string, unknown>, element: Element): boolean => {
  const entryId = entryIdOf(element);
  return shown.has(motionIdOf(element)) || (entryId !== null && shown.has(entryId));
};

type ScopeProps = {
  /** The groups that the list shows, in their order. Keep the array while they do not change. */
  groups: readonly SessionNavigationGroup[];
  /** Until the initial read ends, the list shows each change at once. Later loads keep the motion. */
  isLoading: boolean;
  /** A collapsed group shows no rows, so a row that goes there leaves and one that comes enters. */
  collapsedGroups?: ReadonlySet<string> | undefined;
  className?: string | undefined;
  /** Renders the section of a group. */
  children: (group: SessionNavigationGroup) => ReactElement;
};

/** The places before a commit, and copies of the elements that the commit removes. */
type Snapshot = {
  places: Map<string, DOMRect>;
  groups: Map<string, SessionGroupId>;
  leaving: { id: string; copy: HTMLElement; place: DOMRect }[];
};

/** The motion ids and session ids that the groups show, with the group of each. */
const shownIds = (
  shownGroups: readonly SessionNavigationGroup[],
  collapsedGroups: ReadonlySet<string> | undefined,
): Map<string, SessionGroupId> => {
  const ids = new Map<string, SessionGroupId>();
  for (const group of shownGroups) {
    ids.set(`header:${group.id}`, group.id);
    if (collapsedGroups?.has(group.id)) continue;
    for (const entry of group.entries) {
      ids.set(`row:${sessionMotionKey(entry)}`, group.id);
      ids.set(`entry:${entry.key}`, group.id);
    }
  }
  return ids;
};

const prefersReducedMotion = (): boolean =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * A copy of what leaves, outside React. It leaves out the moving elements that `keep` names, and
 * it takes no input and no ids.
 */
const inertCopy = (element: HTMLElement, keep: ReadonlyMap<string, unknown>): HTMLElement => {
  // SAFETY: the clone of an HTMLElement is an HTMLElement of the same type.
  const copy = element.cloneNode(true) as HTMLElement;
  for (const node of copy.querySelectorAll(`[${MOTION_ATTRIBUTE}]`)) {
    if (staysIn(keep, node)) node.remove();
  }
  for (const node of [copy, ...copy.querySelectorAll(`[id],[${MOTION_ATTRIBUTE}]`)]) {
    node.removeAttribute("id");
    node.removeAttribute(MOTION_ATTRIBUTE);
  }
  copy.removeAttribute(GROUP_ATTRIBUTE);
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  return copy;
};

/**
 * The motion scope of a session list. A row that changes its group moves from its last place to
 * its new place above the other rows, and the other rows and headers slide to their new places. A
 * new row fades in. A row or a group that leaves fades out at its last place, and takes no space.
 *
 * Each motion runs with the Web Animations API on `transform` and `opacity` only. The compositor
 * plays it, so it stays smooth while React renders the rest of the page. The scope reads the
 * places before each commit and plays the motion from them after the commit. The rows of the
 * initial read show at once.
 */
export class SessionMotionScope extends Component<ScopeProps> {
  private readonly container = createRef<HTMLDivElement>();
  private readonly layer = createRef<HTMLDivElement>();
  private ready = false;
  /** The running move of each element, with the layout place where it ends. */
  private readonly moves = new WeakMap<
    HTMLElement,
    { animations: Animation[]; left: number; top: number }
  >();
  /** The copies that fade out now, by motion id. An element that comes back replaces its copy. */
  private readonly copies = new Map<string, { copy: HTMLElement; fade: Animation }>();

  override componentDidMount(): void {
    this.ready = !this.props.isLoading;
  }

  override componentWillUnmount(): void {
    for (const { copy } of this.copies.values()) copy.remove();
    this.copies.clear();
  }

  override getSnapshotBeforeUpdate(previous: ScopeProps): Snapshot | null {
    const { groups, collapsedGroups } = this.props;
    if (previous.groups === groups && previous.collapsedGroups === collapsedGroups) return null;
    const container = this.container.current;
    if (!this.ready || !container || prefersReducedMotion()) return null;
    // A hidden list has no places to animate.
    if (container.getBoundingClientRect().width === 0) return null;
    const next = shownIds(groups, collapsedGroups);
    const leaving: Snapshot["leaving"] = [];
    const copied = new Set<Element>();
    // A group that leaves fades out as one copy, without the rows that move to another group.
    for (const section of container.querySelectorAll<HTMLElement>(`[${GROUP_ATTRIBUTE}]`)) {
      const id = `header:${section.getAttribute(GROUP_ATTRIBUTE)}`;
      if (next.has(id)) continue;
      for (const element of section.querySelectorAll(`[${MOTION_ATTRIBUTE}]`)) copied.add(element);
      leaving.push({ id, copy: inertCopy(section, next), place: section.getBoundingClientRect() });
    }
    const places = new Map<string, DOMRect>();
    for (const element of container.querySelectorAll<HTMLElement>(`[${MOTION_ATTRIBUTE}]`)) {
      const id = motionIdOf(element);
      const place = element.getBoundingClientRect();
      places.set(id, place);
      const entryId = entryIdOf(element);
      if (entryId !== null) places.set(entryId, place);
      if (!staysIn(next, element) && !copied.has(element)) {
        leaving.push({ id, copy: inertCopy(element, next), place });
      }
    }
    return { places, groups: shownIds(previous.groups, previous.collapsedGroups), leaving };
  }

  override componentDidUpdate(
    _previous: ScopeProps,
    _state: Readonly<Record<never, never>>,
    snapshot: Snapshot | null,
  ): void {
    if (!this.props.isLoading) this.ready = true;
    const container = this.container.current;
    if (!snapshot || !container) return;
    const elements = [...container.querySelectorAll<HTMLElement>(`[${MOTION_ATTRIBUTE}]`)];
    // Each group of reads comes before the writes that follow it. A read after `cancel`, `animate`,
    // or `remove` forces a new layout, so a loop that mixes them lays out the list for each row.
    // A transform does not change these offsets, so they stay correct when a move ends or starts.
    const offsets = elements.map((element) => ({
      left: element.offsetLeft,
      top: element.offsetTop,
    }));
    // A move that still ends at the layout place of its element keeps running. The compositor can
    // be ahead of the place that the page reads, so a restart would jump back. Another running move
    // ends here, and the new move starts from the place that it showed.
    const running = new Set<HTMLElement>();
    elements.forEach((element, index) => {
      const move = this.moves.get(element);
      if (!move) return;
      const playing = move.animations[0]?.playState === "running";
      const { left, top } = offsets[index]!;
      if (playing && move.left === left && move.top === top) {
        running.add(element);
      } else {
        for (const animation of move.animations) animation.cancel();
        this.moves.delete(element);
      }
    });
    const origin = container.getBoundingClientRect();
    const places = elements.map((element) => element.getBoundingClientRect());
    const groups = shownIds(this.props.groups, this.props.collapsedGroups);
    // An element that comes back while its copy fades out starts from that copy.
    const replaced = [...this.copies].filter(([id]) => groups.has(id));
    const returning = new Map(
      replaced.map(([id, { copy }]) => [
        id,
        { place: copy.getBoundingClientRect(), opacity: Number(getComputedStyle(copy).opacity) },
      ]),
    );
    for (const [id, { copy, fade }] of replaced) {
      fade.cancel();
      copy.remove();
      this.copies.delete(id);
    }
    for (const { id, copy, place } of snapshot.leaving) this.fadeOut(id, copy, place, origin);
    // The copies of what leaves show behind the rows, and the rows that move cover them.
    const covers = this.copies.size > 0;
    elements.forEach((element, index) => {
      if (running.has(element)) return;
      const id = motionIdOf(element);
      const back = returning.get(id);
      const entryId = entryIdOf(element);
      const from =
        snapshot.places.get(id) ??
        (entryId === null ? undefined : snapshot.places.get(entryId)) ??
        back?.place;
      if (!from) {
        // A new row fades in when the rows after it have made most of its space.
        element.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: ms(SESSION_LIST_MOTION.enter),
          delay: id.startsWith("row:") ? ms(SESSION_LIST_MOTION.enterDelay) : 0,
          easing: MOTION_EASE_OUT,
          fill: "backwards",
        });
        return;
      }
      if (back) {
        element.animate([{ opacity: back.opacity }, { opacity: 1 }], {
          duration: ms(SESSION_LIST_MOTION.reshow),
          easing: MOTION_EASE_OUT,
        });
      }
      const place = places[index]!;
      const x = from.left - place.left;
      const y = from.top - place.top;
      if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) return;
      const lastGroup =
        snapshot.groups.get(id) ?? (entryId === null ? undefined : snapshot.groups.get(entryId));
      // A row that changes its group moves at once, above the copies and the other rows.
      const changesGroup = lastGroup !== undefined && lastGroup !== groups.get(id);
      const timing = { duration: ms(SESSION_LIST_MOTION.move), easing: MOTION_EASE_OUT };
      const animations = [
        element.animate(
          [{ transform: `translate(${x}px, ${y}px)` }, { transform: "translate(0, 0)" }],
          timing,
        ),
      ];
      if (changesGroup) animations.push(element.animate(LIFT_KEYFRAMES, timing));
      else if (covers) animations.push(element.animate(COVER_KEYFRAMES, timing));
      this.moves.set(element, { animations, ...offsets[index]! });
    });
  }

  /** Shows the copy of what left at its last place while it fades out. */
  private fadeOut(id: string, copy: HTMLElement, place: DOMRect, origin: DOMRect): void {
    const layer = this.layer.current;
    if (!layer) return;
    Object.assign(copy.style, {
      position: "absolute",
      top: `${place.top - origin.top}px`,
      left: `${place.left - origin.left}px`,
      width: `${place.width}px`,
      margin: "0",
    });
    layer.append(copy);
    const fade = copy.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: ms(SESSION_LIST_MOTION.exit),
      easing: MOTION_EASE_OUT,
      fill: "forwards",
    });
    this.copies.get(id)?.fade.cancel();
    this.copies.set(id, { copy, fade });
    const remove = () => {
      copy.remove();
      if (this.copies.get(id)?.copy === copy) this.copies.delete(id);
    };
    fade.addEventListener("finish", remove);
    fade.addEventListener("cancel", remove);
  }

  override render(): ReactNode {
    const { groups, className, children } = this.props;
    return (
      // The list isolates its layers, so the copies can show behind its rows.
      <div ref={this.container} className={cn("relative isolate", className)}>
        {groups.map((group) => (
          <Fragment key={group.id}>{children(group)}</Fragment>
        ))}
        {/* The copies of what leaves show here, behind the rows, at their last places. A copied row
        is an li outside its list, so the layer removes its list marker. */}
        <div ref={this.layer} className="pointer-events-none absolute inset-0 -z-10 list-none" />
      </div>
    );
  }
}
